import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { execFile } from 'node:child_process';
import {
  USER_BIN_DIR,
  getFfmpegPath,
  getFfprobePath,
  getYtDlpPath,
  getYtDlpUpdateTargetPath
} from './config.js';

const GITHUB_LATEST_API = 'https://api.github.com/repos/yt-dlp/yt-dlp-nightly-builds/releases/latest';
const YTDLP_DOWNLOAD_URL = 'https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/yt-dlp.exe';

let updateInProgress = false;

function execVersion(binPath, args) {
  return new Promise((resolve) => {
    if (!fs.existsSync(binPath)) return resolve(null);
    execFile(binPath, args, { windowsHide: true, timeout: 10000, encoding: 'utf8' }, (err, stdout) => {
      if (err) return resolve(null);
      const firstLine = String(stdout || '').split(/\r?\n/)[0]?.trim() || null;
      resolve(firstLine);
    });
  });
}

export async function getEngineStatus() {
  const ytdlpPath = getYtDlpPath();
  const ffmpegPath = getFfmpegPath();
  const ffprobePath = getFfprobePath();

  const [ytdlpVersion, ffmpegBanner] = await Promise.all([
    execVersion(ytdlpPath, ['--version']),
    execVersion(ffmpegPath, ['-version'])
  ]);

  const ffmpegMatch = ffmpegBanner ? ffmpegBanner.match(/ffmpeg version\s+([^\s]+)/i) : null;

  return {
    ready: Boolean(ytdlpVersion && ffmpegBanner),
    ytdlp: {
      installed: Boolean(ytdlpVersion),
      version: ytdlpVersion,
      path: ytdlpPath
    },
    ffmpeg: {
      installed: Boolean(ffmpegBanner),
      version: ffmpegMatch ? ffmpegMatch[1] : ffmpegBanner,
      path: ffmpegPath,
      ffprobeInstalled: fs.existsSync(ffprobePath)
    },
    jsRuntime: {
      name: process.versions?.electron ? 'Electron Node.js' : 'Node.js',
      version: process.version,
      path: process.execPath
    },
    updating: updateInProgress
  };
}

export async function checkYtDlpUpdate() {
  const current = await execVersion(getYtDlpPath(), ['--version']);
  try {
    const res = await fetch(GITHUB_LATEST_API, {
      headers: {
        'User-Agent': 'VeloDrop/1.0',
        Accept: 'application/vnd.github+json'
      },
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const json = await res.json();
    const latest = String(json.tag_name || '').trim();
    const hasUpdate = Boolean(latest && current && latest !== current);
    return {
      current,
      latest,
      hasUpdate,
      publishedAt: json.published_at || null,
      releaseUrl: json.html_url || null
    };
  } catch (err) {
    return {
      current,
      latest: null,
      hasUpdate: false,
      error: `Não foi possível verificar atualizações: ${err.message}`
    };
  }
}

export async function updateYtDlp(onProgress) {
  if (updateInProgress) {
    throw new Error('Já existe uma atualização do motor em andamento.');
  }
  updateInProgress = true;
  fs.mkdirSync(USER_BIN_DIR, { recursive: true });

  const targetPath = getYtDlpUpdateTargetPath();
  const tmpPath = `${targetPath}.new`;

  try {
    onProgress?.({ stage: 'connecting', progress: 5, message: 'Conectando ao GitHub oficial do yt-dlp...' });

    const response = await fetch(YTDLP_DOWNLOAD_URL, {
      redirect: 'follow',
      headers: { 'User-Agent': 'VeloDrop/1.0' },
      signal: AbortSignal.timeout(120000)
    });

    if (!response.ok || !response.body) {
      throw new Error(`Falha ao baixar yt-dlp.exe (HTTP ${response.status}).`);
    }

    const totalBytes = Number(response.headers.get('content-length') || 0);
    let downloaded = 0;

    const reader = response.body.getReader();
    const nodeStream = new Readable({
      async read() {
        try {
          const { done, value } = await reader.read();
          if (done) {
            this.push(null);
            return;
          }
          downloaded += value.byteLength;
          if (totalBytes > 0) {
            const pct = Math.min(92, Math.round(10 + (downloaded / totalBytes) * 82));
            onProgress?.({
              stage: 'downloading',
              progress: pct,
              message: `Baixando yt-dlp (${(downloaded / 1048576).toFixed(1)} / ${(totalBytes / 1048576).toFixed(1)} MB)...`
            });
          }
          this.push(Buffer.from(value));
        } catch (err) {
          this.destroy(err);
        }
      }
    });

    await pipeline(nodeStream, fs.createWriteStream(tmpPath));

    onProgress?.({ stage: 'verifying', progress: 95, message: 'Verificando novo binário...' });
    const newVersion = await execVersion(tmpPath, ['--version']);
    if (!newVersion) {
      throw new Error('O arquivo baixado não respondeu corretamente.');
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    if (fs.existsSync(targetPath)) {
      const backupPath = `${targetPath}.bak`;
      try {
        if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
        fs.renameSync(targetPath, backupPath);
        fs.renameSync(tmpPath, targetPath);
        fs.unlinkSync(backupPath);
      } catch (swapErr) {
        if (!fs.existsSync(targetPath) && fs.existsSync(backupPath)) {
          fs.renameSync(backupPath, targetPath);
        }
        throw new Error(
          `Não foi possível substituir yt-dlp.exe (talvez haja um download em execução): ${swapErr.message}`
        );
      }
    } else {
      fs.renameSync(tmpPath, targetPath);
    }

    onProgress?.({ stage: 'done', progress: 100, message: `Motor atualizado para yt-dlp ${newVersion}!` });
    return { updated: true, version: newVersion };
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }
    updateInProgress = false;
  }
}
