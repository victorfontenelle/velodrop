import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SLIM_BIN_DIR = path.join(ROOT_DIR, 'src-tauri', 'resources', 'bin');
const EXISTING_YTDLP = path.join(ROOT_DIR, 'bin', 'yt-dlp.exe');

const YTDLP_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
// Build shared oficial do yt-dlp: ffmpeg.exe e ffprobe.exe compartilham as mesmas DLLs (quase metade do tamanho!)
const FFMPEG_SHARED_URL =
  'https://github.com/yt-dlp/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl-shared.zip';

async function downloadFile(url, destPath, label) {
  console.log(`[VeloDrop Slim] Baixando ${label}...`);
  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'VeloDrop/1.0' }
  });
  if (!response.ok || !response.body) {
    throw new Error(`Falha ao baixar ${label}: HTTP ${response.status} ${response.statusText}`);
  }
  const totalBytes = Number(response.headers.get('content-length') || 0);
  const tmpPath = `${destPath}.part`;
  const fileStream = fs.createWriteStream(tmpPath);

  let downloaded = 0;
  let lastPct = -1;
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
          const pct = Math.floor((downloaded / totalBytes) * 100);
          if (pct !== lastPct && (pct % 20 === 0 || pct === 100)) {
            lastPct = pct;
            process.stdout.write(`\r[VeloDrop Slim] ${label}: ${pct}% (${(downloaded / 1048576).toFixed(1)} MB)`);
          }
        }
        this.push(Buffer.from(value));
      } catch (err) {
        this.destroy(err);
      }
    }
  });

  await pipeline(nodeStream, fileStream);
  if (totalBytes > 0) process.stdout.write('\n');

  if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
  fs.renameSync(tmpPath, destPath);
}

function findDirContaining(dir, filename) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findDirContaining(full, filename);
      if (found) return found;
    } else if (entry.name.toLowerCase() === filename.toLowerCase()) {
      return dir;
    }
  }
  return null;
}

async function installYtDlp() {
  const dest = path.join(SLIM_BIN_DIR, 'yt-dlp.exe');
  if (fs.existsSync(dest)) {
    console.log('[VeloDrop Slim] yt-dlp.exe já presente.');
    return;
  }
  if (fs.existsSync(EXISTING_YTDLP)) {
    fs.copyFileSync(EXISTING_YTDLP, dest);
    console.log('[VeloDrop Slim] yt-dlp.exe copiado da pasta bin/.');
    return;
  }
  await downloadFile(YTDLP_URL, dest, 'yt-dlp.exe');
}

async function installFfmpegShared() {
  const ffmpegDest = path.join(SLIM_BIN_DIR, 'ffmpeg.exe');
  const ffprobeDest = path.join(SLIM_BIN_DIR, 'ffprobe.exe');
  const hasDlls = fs.readdirSync(SLIM_BIN_DIR).some((f) => f.toLowerCase().endsWith('.dll'));
  if (fs.existsSync(ffmpegDest) && fs.existsSync(ffprobeDest) && hasDlls) {
    console.log('[VeloDrop Slim] FFmpeg shared já instalado.');
    return;
  }

  const tmpZip = path.join(SLIM_BIN_DIR, '_ffmpeg_shared.zip');
  const tmpDir = path.join(SLIM_BIN_DIR, '_ffmpeg_shared_tmp');
  try {
    await downloadFile(FFMPEG_SHARED_URL, tmpZip, 'FFmpeg Shared (yt-dlp build)');
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.mkdirSync(tmpDir, { recursive: true });
    execFileSync('tar.exe', ['-xf', tmpZip, '-C', tmpDir], { stdio: 'inherit' });

    const binFolder = findDirContaining(tmpDir, 'ffmpeg.exe');
    if (!binFolder) throw new Error('Pasta bin não encontrada no pacote FFmpeg shared.');

    for (const file of fs.readdirSync(binFolder)) {
      const lower = file.toLowerCase();
      if (lower === 'ffmpeg.exe' || lower === 'ffprobe.exe' || lower.endsWith('.dll')) {
        fs.copyFileSync(path.join(binFolder, file), path.join(SLIM_BIN_DIR, file));
      }
    }
    console.log('[VeloDrop Slim] FFmpeg shared + DLLs instalados!');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip);
  }
}

async function installJsRuntime() {
  const qjsDest = path.join(SLIM_BIN_DIR, 'qjs.exe');
  const denoDest = path.join(SLIM_BIN_DIR, 'deno.exe');
  if (fs.existsSync(qjsDest) || fs.existsSync(denoDest)) {
    console.log('[VeloDrop Slim] Runtime JS já instalado.');
    return;
  }

  // Tenta primeiro QuickJS-NG (~1.5 MB! Ultra leve e suportado nativamente pelo yt-dlp)
  try {
    const res = await fetch('https://api.github.com/repos/quickjs-ng/quickjs/releases/latest', {
      headers: { 'User-Agent': 'VeloDrop/1.0', Accept: 'application/vnd.github+json' }
    });
    if (res.ok) {
      const rel = await res.json();
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      const winExe = assets.find((a) => /qjs.*win.*x86_64.*\.exe$/i.test(a.name) || /qjs-windows-x86_64\.exe$/i.test(a.name));
      const winZip = assets.find((a) => /win.*(x86_64|x64).*\.zip$/i.test(a.name));

      if (winExe) {
        await downloadFile(winExe.browser_download_url, qjsDest, `QuickJS-NG (${winExe.name})`);
        return;
      }
      if (winZip) {
        const tmpZip = path.join(SLIM_BIN_DIR, '_qjs.zip');
        const tmpDir = path.join(SLIM_BIN_DIR, '_qjs_tmp');
        try {
          await downloadFile(winZip.browser_download_url, tmpZip, `QuickJS-NG (${winZip.name})`);
          fs.mkdirSync(tmpDir, { recursive: true });
          execFileSync('tar.exe', ['-xf', tmpZip, '-C', tmpDir], { stdio: 'inherit' });
          const qDir = findDirContaining(tmpDir, 'qjs.exe');
          if (qDir) {
            fs.copyFileSync(path.join(qDir, 'qjs.exe'), qjsDest);
            console.log('[VeloDrop Slim] QuickJS-NG instalado!');
            return;
          }
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
          if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip);
        }
      }
    }
  } catch (err) {
    console.warn('[VeloDrop Slim] QuickJS-NG indisponível, usando fallback Deno:', err.message);
  }

  // Fallback oficial padrão do yt-dlp: Deno
  const denoZipUrl = 'https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip';
  const tmpZip = path.join(SLIM_BIN_DIR, '_deno.zip');
  const tmpDir = path.join(SLIM_BIN_DIR, '_deno_tmp');
  try {
    await downloadFile(denoZipUrl, tmpZip, 'Deno JS Runtime');
    fs.mkdirSync(tmpDir, { recursive: true });
    execFileSync('tar.exe', ['-xf', tmpZip, '-C', tmpDir], { stdio: 'inherit' });
    const dDir = findDirContaining(tmpDir, 'deno.exe');
    if (!dDir) throw new Error('deno.exe não encontrado no zip.');
    fs.copyFileSync(path.join(dDir, 'deno.exe'), denoDest);
    console.log('[VeloDrop Slim] Deno instalado!');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip);
  }
}

async function main() {
  fs.mkdirSync(SLIM_BIN_DIR, { recursive: true });
  await installYtDlp();
  await installFfmpegShared();
  await installJsRuntime();

  let totalBytes = 0;
  for (const f of fs.readdirSync(SLIM_BIN_DIR)) {
    const stat = fs.statSync(path.join(SLIM_BIN_DIR, f));
    if (stat.isFile()) totalBytes += stat.size;
  }
  console.log(`[VeloDrop Slim] Total em resources/bin: ${(totalBytes / 1048576).toFixed(1)} MB`);

  try {
    console.log('  - yt-dlp:', execFileSync(path.join(SLIM_BIN_DIR, 'yt-dlp.exe'), ['--version'], { encoding: 'utf8' }).trim());
    console.log('  - ffmpeg:', execFileSync(path.join(SLIM_BIN_DIR, 'ffmpeg.exe'), ['-version'], { encoding: 'utf8' }).split('\n')[0].trim());
    if (fs.existsSync(path.join(SLIM_BIN_DIR, 'qjs.exe'))) {
      console.log('  - jsRuntime: QuickJS-NG (qjs.exe)');
    } else if (fs.existsSync(path.join(SLIM_BIN_DIR, 'deno.exe'))) {
      console.log('  - jsRuntime:', execFileSync(path.join(SLIM_BIN_DIR, 'deno.exe'), ['--version'], { encoding: 'utf8' }).split('\n')[0].trim());
    }
  } catch (err) {
    console.error('Aviso ao verificar binários:', err.message);
  }
}

main().catch((err) => {
  console.error('[VeloDrop Slim] Erro:', err.message);
  process.exit(1);
});
