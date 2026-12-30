import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COOKIES_PATH,
  DEFAULT_PORT,
  PUBLIC_DIR,
  ensureDirectories,
  getCookiesFileInfo,
  loadSettings,
  saveSettings
} from './config.js';
import { analyzeMedia, detectPlatform, normalizeUrl } from './engine.js';
import { DownloadQueue } from './queue.js';
import { checkYtDlpUpdate, getEngineStatus, updateYtDlp } from './updater.js';
import { openInExplorer, openMediaFile, pickWindowsFolder } from './windows-tools.js';

ensureDirectories();

const queue = new DownloadQueue();
const thumbCache = new Map();
const MAX_THUMB_CACHE = 60;
let activeDesktopBridge = null;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg'
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Corpo da requisição excedeu o limite permitido.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('JSON inválido no corpo da requisição.'));
      }
    });
    req.on('error', reject);
  });
}

function isPrivateHost(hostname) {
  const h = hostname.toLowerCase();
  return (
    h === 'localhost' ||
    h === '::1' ||
    h.startsWith('127.') ||
    h.startsWith('10.') ||
    h.startsWith('192.168.') ||
    h.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(h)
  );
}

async function handleThumbProxy(urlObj, res) {
  const rawTarget = urlObj.searchParams.get('url');
  if (!rawTarget) {
    res.writeHead(400);
    return res.end('Missing url');
  }

  let parsed;
  try {
    parsed = new URL(rawTarget);
  } catch {
    res.writeHead(400);
    return res.end('Invalid url');
  }

  if (!['http:', 'https:'].includes(parsed.protocol) || isPrivateHost(parsed.hostname)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  const cached = thumbCache.get(rawTarget);
  if (cached) {
    res.writeHead(200, {
      'Content-Type': cached.contentType,
      'Cache-Control': 'public, max-age=3600'
    });
    return res.end(cached.buffer);
  }

  try {
    const upstream = await fetch(rawTarget, {
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
      },
      signal: AbortSignal.timeout(10000)
    });

    if (!upstream.ok) {
      res.writeHead(upstream.status);
      return res.end();
    }

    const contentType = upstream.headers.get('content-type') || 'image/jpeg';
    if (!contentType.startsWith('image/')) {
      res.writeHead(415);
      return res.end();
    }

    const arrayBuf = await upstream.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);

    if (buffer.length <= 2 * 1024 * 1024) {
      if (thumbCache.size >= MAX_THUMB_CACHE) {
        const oldestKey = thumbCache.keys().next().value;
        thumbCache.delete(oldestKey);
      }
      thumbCache.set(rawTarget, { buffer, contentType });
    }

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=3600'
    });
    res.end(buffer);
  } catch {
    res.writeHead(502);
    res.end();
  }
}

function serveStatic(reqPath, res) {
  let cleanPath = reqPath === '/' ? '/index.html' : reqPath;
  try {
    cleanPath = decodeURIComponent(cleanPath);
  } catch {
    res.writeHead(400);
    return res.end('Bad Request');
  }

  const resolved = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }

  const ext = path.extname(resolved).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': ['.html', '.css', '.js'].includes(ext) ? 'no-cache' : 'public, max-age=300'
  });
  fs.createReadStream(resolved).pipe(res);
}

function isAllowedMediaPath(filePath) {
  if (!filePath) return false;
  const resolved = path.resolve(filePath);
  const settings = loadSettings();
  const dlDir = path.resolve(settings.downloadDir);

  const normalizedRes = resolved.toLowerCase();
  const normalizedDir = dlDir.toLowerCase();
  if (normalizedRes === normalizedDir || normalizedRes.startsWith(`${normalizedDir}${path.sep}`)) {
    return true;
  }

  const state = queue.getState();
  const recordedPaths = [
    ...state.jobs.map((j) => j.filePath),
    ...state.history.map((h) => h.filePath)
  ].filter(Boolean);

  return recordedPaths.some((p) => path.resolve(p).toLowerCase() === normalizedRes);
}

function handleMediaStream(req, res, urlObj) {
  const rawPath = urlObj.searchParams.get('path');
  if (!rawPath || !isAllowedMediaPath(rawPath)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Acesso negado.');
  }

  const resolved = path.resolve(rawPath);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Arquivo não encontrado.');
  }

  const stat = fs.statSync(resolved);
  const fileSize = stat.size;
  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const range = req.headers.range;

  if (range) {
    const match = range.match(/bytes=(\d*)-(\d*)/);
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
      return res.end();
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), fileSize - 1) : fileSize - 1;
    if (start >= fileSize || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
      return res.end();
    }
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType
    });
    fs.createReadStream(resolved, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': fileSize,
      'Accept-Ranges': 'bytes',
      'Content-Type': contentType
    });
    fs.createReadStream(resolved).pipe(res);
  }
}

async function handleApi(req, res, urlObj) {
  const method = req.method || 'GET';
  const pathname = urlObj.pathname;

  // Streaming local de mídia (suporte a Range 206 para o player embutido)
  if (method === 'GET' && pathname === '/api/media') {
    return handleMediaStream(req, res, urlObj);
  }

  // Health + Bootstrap state
  if (method === 'GET' && pathname === '/api/health') {
    const [engine, settings, cookiesInfo] = await Promise.all([
      getEngineStatus(),
      Promise.resolve(loadSettings()),
      Promise.resolve(getCookiesFileInfo())
    ]);
    return sendJson(res, 200, {
      ok: true,
      app: 'VeloDrop',
      version: '1.0.0',
      engine,
      settings,
      cookiesInfo,
      queue: queue.getState()
    });
  }

  // SSE stream para progresso em tempo real
  if (method === 'GET' && pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(`event: queue:sync\ndata: ${JSON.stringify(queue.getState())}\n\n`);
    queue.addSseClient(res);

    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(heartbeat);
      }
    }, 25000);
    req.on('close', () => clearInterval(heartbeat));
    return;
  }

  // Proxy de thumbnail (evita 403/CORP de Instagram e TikTok)
  if (method === 'GET' && pathname === '/api/thumb') {
    return handleThumbProxy(urlObj, res);
  }

  // Analisar URL e listar formatos reais disponíveis
  if (method === 'POST' && pathname === '/api/analyze') {
    const body = await readJsonBody(req);
    const settings = loadSettings();
    try {
      const result = await analyzeMedia(body.url, settings, {
        includePlaylist: Boolean(body.includePlaylist)
      });
      return sendJson(res, 200, { ok: true, data: result });
    } catch (err) {
      return sendJson(res, 422, {
        ok: false,
        error: err.message,
        details: err.details || null
      });
    }
  }

  // Enfileirar 1 ou vários downloads
  if (method === 'POST' && pathname === '/api/downloads') {
    const body = await readJsonBody(req);

    // Modo lote (vários links colados de uma vez)
    if (Array.isArray(body.urls) && body.urls.length > 0) {
      const jobs = [];
      const errors = [];
      for (const rawUrl of body.urls) {
        try {
          const normalized = normalizeUrl(rawUrl);
          const platform = detectPlatform(normalized);
          const job = queue.enqueue({
            ...body,
            url: normalized,
            platform,
            title: body.titles?.[rawUrl] || normalized
          });
          jobs.push(job);
        } catch (err) {
          errors.push({ url: rawUrl, error: err.message });
        }
      }
      return sendJson(res, 201, { ok: true, jobs, errors });
    }

    try {
      const job = queue.enqueue(body);
      return sendJson(res, 201, { ok: true, job });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // Limpar fila concluída/cancelada
  if (method === 'POST' && pathname === '/api/downloads/clear') {
    queue.clearFinishedJobs();
    return sendJson(res, 200, { ok: true });
  }

  // Ações por job ID
  const jobActionMatch = pathname.match(/^\/api\/downloads\/([^/]+)\/(cancel|retry)$/);
  if (method === 'POST' && jobActionMatch) {
    const [, jobId, action] = jobActionMatch;
    if (action === 'cancel') {
      const cancelled = queue.cancel(jobId);
      return sendJson(res, cancelled ? 200 : 404, { ok: cancelled });
    }
    if (action === 'retry') {
      const job = queue.retry(jobId);
      return sendJson(res, job ? 200 : 404, { ok: Boolean(job), job });
    }
  }

  const jobDeleteMatch = pathname.match(/^\/api\/downloads\/([^/]+)$/);
  if (method === 'DELETE' && jobDeleteMatch) {
    const removed = queue.removeJob(jobDeleteMatch[1]);
    return sendJson(res, removed ? 200 : 404, { ok: removed });
  }

  // Histórico
  if (method === 'DELETE' && pathname === '/api/history') {
    queue.clearHistory();
    return sendJson(res, 200, { ok: true });
  }

  const histDeleteMatch = pathname.match(/^\/api\/history\/([^/]+)$/);
  if (method === 'DELETE' && histDeleteMatch) {
    queue.removeHistoryItem(histDeleteMatch[1]);
    return sendJson(res, 200, { ok: true });
  }

  // Configurações
  if (method === 'GET' && pathname === '/api/settings') {
    return sendJson(res, 200, {
      ok: true,
      settings: loadSettings(),
      cookiesInfo: getCookiesFileInfo()
    });
  }

  if (method === 'PUT' && pathname === '/api/settings') {
    const body = await readJsonBody(req);
    const updated = saveSettings(body);
    return sendJson(res, 200, {
      ok: true,
      settings: updated,
      cookiesInfo: getCookiesFileInfo()
    });
  }

  // Upload/salva arquivo cookies.txt (Netscape format)
  if (method === 'POST' && pathname === '/api/cookies') {
    const body = await readJsonBody(req, 5 * 1024 * 1024);
    const content = String(body.content || '').trim();
    if (!content || content.length < 20) {
      return sendJson(res, 400, {
        ok: false,
        error: 'O arquivo cookies.txt está vazio ou inválido.'
      });
    }
    fs.writeFileSync(COOKIES_PATH, content, 'utf8');
    const settings = saveSettings({ cookieSource: 'file' });
    return sendJson(res, 200, {
      ok: true,
      settings,
      cookiesInfo: getCookiesFileInfo()
    });
  }

  if (method === 'DELETE' && pathname === '/api/cookies') {
    if (fs.existsSync(COOKIES_PATH)) {
      fs.unlinkSync(COOKIES_PATH);
    }
    const current = loadSettings();
    const settings =
      current.cookieSource === 'file' ? saveSettings({ cookieSource: 'none' }) : current;
    return sendJson(res, 200, {
      ok: true,
      settings,
      cookiesInfo: getCookiesFileInfo()
    });
  }

  // Ferramentas nativas do Windows (usa bridge nativo do Electron quando disponível)
  if (method === 'POST' && pathname === '/api/pick-folder') {
    try {
      const settings = loadSettings();
      const selected = activeDesktopBridge?.pickFolder
        ? await activeDesktopBridge.pickFolder(settings.downloadDir)
        : await pickWindowsFolder(settings.downloadDir);
      return sendJson(res, 200, { ok: true, path: selected });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  if (method === 'POST' && pathname === '/api/open-folder') {
    const body = await readJsonBody(req);
    try {
      const target = body.path || loadSettings().downloadDir;
      fs.mkdirSync(loadSettings().downloadDir, { recursive: true });
      const result = activeDesktopBridge?.openFolder
        ? await activeDesktopBridge.openFolder(target)
        : await openInExplorer(target);
      return sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (method === 'POST' && pathname === '/api/open-file') {
    const body = await readJsonBody(req);
    try {
      const result = activeDesktopBridge?.openFile
        ? await activeDesktopBridge.openFile(body.path)
        : await openMediaFile(body.path);
      return sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // Motor yt-dlp: verificação e atualização com 1 clique
  if (method === 'GET' && pathname === '/api/engine/status') {
    const engine = await getEngineStatus();
    return sendJson(res, 200, { ok: true, engine });
  }

  if (method === 'GET' && pathname === '/api/engine/check-update') {
    const result = await checkYtDlpUpdate();
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (method === 'POST' && pathname === '/api/engine/update') {
    try {
      const result = await updateYtDlp((progress) => {
        queue.broadcast('engine:update', progress);
      });
      const engine = await getEngineStatus();
      return sendJson(res, 200, { ok: true, ...result, engine });
    } catch (err) {
      queue.broadcast('engine:update', {
        stage: 'error',
        progress: 0,
        message: err.message
      });
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  return sendJson(res, 404, { ok: false, error: 'Endpoint não encontrado.' });
}

export function startServer({ port = DEFAULT_PORT, desktopBridge = null } = {}) {
  ensureDirectories();
  activeDesktopBridge = desktopBridge;

  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const addr = server.address();
        const activePort = typeof addr === 'object' && addr ? addr.port : port;
        const urlObj = new URL(req.url || '/', `http://127.0.0.1:${activePort}`);
        if (urlObj.pathname.startsWith('/api/')) {
          await handleApi(req, res, urlObj);
        } else {
          serveStatic(urlObj.pathname, res);
        }
      } catch (err) {
        if (!res.headersSent) {
          sendJson(res, 500, { ok: false, error: err.message || 'Erro interno no servidor.' });
        }
      }
    });

    server.on('error', reject);

    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      const url = `http://127.0.0.1:${boundPort}`;
      console.log(`[VeloDrop] Servidor online em ${url}`);
      resolve({
        server,
        port: boundPort,
        url,
        close: () =>
          new Promise((done) => {
            queue.cancelAll();
            server.close(() => done());
          })
      });
    });
  });
}

const isDirectEntry =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  startServer({ port: DEFAULT_PORT }).catch((err) => {
    if (err.code === 'EADDRINUSE') {
      console.log(`[VeloDrop] Já existe uma instância rodando em http://127.0.0.1:${DEFAULT_PORT}`);
      process.exit(0);
    }
    console.error('[VeloDrop] Erro ao iniciar servidor:', err);
    process.exit(1);
  });
}
