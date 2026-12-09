import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const BIN_DIR = path.join(ROOT_DIR, 'bin');

const YTDLP_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
const FFMPEG_ZIP_URL = 'https://github.com/yt-dlp/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip';

async function downloadFile(url, destPath, label) {
  console.log(`[VeloDrop] Baixando ${label}...`);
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
          if (pct !== lastPct && (pct % 10 === 0 || pct === 100)) {
            lastPct = pct;
            process.stdout.write(`\r[VeloDrop] ${label}: ${pct}% (${(downloaded / 1048576).toFixed(1)} MB)`);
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

  if (fs.existsSync(destPath)) {
    fs.unlinkSync(destPath);
  }
  fs.renameSync(tmpPath, destPath);
  console.log(`[VeloDrop] ${label} salvo em ${destPath}`);
}

function findFileRecursive(dir, filename) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFileRecursive(fullPath, filename);
      if (found) return found;
    } else if (entry.name.toLowerCase() === filename.toLowerCase()) {
      return fullPath;
    }
  }
  return null;
}

async function installYtDlp(force = false) {
  const ytdlpPath = path.join(BIN_DIR, 'yt-dlp.exe');
  if (!force && fs.existsSync(ytdlpPath)) {
    console.log('[VeloDrop] yt-dlp.exe já está instalado.');
    return;
  }
  await downloadFile(YTDLP_URL, ytdlpPath, 'yt-dlp.exe');
}

async function installFfmpeg(force = false) {
  const ffmpegPath = path.join(BIN_DIR, 'ffmpeg.exe');
  const ffprobePath = path.join(BIN_DIR, 'ffprobe.exe');
  if (!force && fs.existsSync(ffmpegPath) && fs.existsSync(ffprobePath)) {
    console.log('[VeloDrop] ffmpeg.exe e ffprobe.exe já estão instalados.');
    return;
  }

  const tempDir = path.join(BIN_DIR, '_ffmpeg_tmp');
  const zipPath = path.join(BIN_DIR, 'ffmpeg-temp.zip');

  try {
    await downloadFile(FFMPEG_ZIP_URL, zipPath, 'FFmpeg (build yt-dlp)');
    fs.rmSync(tempDir, { recursive: true, force: true });
    fs.mkdirSync(tempDir, { recursive: true });

    console.log('[VeloDrop] Extraindo ffmpeg.exe e ffprobe.exe...');
    execFileSync('tar.exe', ['-xf', zipPath, '-C', tempDir], { stdio: 'inherit' });

    const extractedFfmpeg = findFileRecursive(tempDir, 'ffmpeg.exe');
    const extractedFfprobe = findFileRecursive(tempDir, 'ffprobe.exe');

    if (!extractedFfmpeg || !extractedFfprobe) {
      throw new Error('Não foi possível encontrar ffmpeg.exe ou ffprobe.exe no pacote baixado.');
    }

    fs.copyFileSync(extractedFfmpeg, ffmpegPath);
    fs.copyFileSync(extractedFfprobe, ffprobePath);
    console.log('[VeloDrop] FFmpeg e FFprobe instalados com sucesso!');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
  }
}

async function main() {
  fs.mkdirSync(BIN_DIR, { recursive: true });
  const force = process.argv.includes('--force');
  const onlyYtDlp = process.argv.includes('--yt-dlp-only');

  await installYtDlp(force);
  if (!onlyYtDlp) {
    await installFfmpeg(force);
  }

  console.log('[VeloDrop] Verificando versões instaladas...');
  try {
    const ytdlpVer = execFileSync(path.join(BIN_DIR, 'yt-dlp.exe'), ['--version'], { encoding: 'utf8' }).trim();
    console.log(`  - yt-dlp: ${ytdlpVer}`);
  } catch (err) {
    console.error('  - yt-dlp: erro ao verificar:', err.message);
  }

  if (!onlyYtDlp) {
    try {
      const ffmpegVer = execFileSync(path.join(BIN_DIR, 'ffmpeg.exe'), ['-version'], { encoding: 'utf8' }).split('\n')[0].trim();
      console.log(`  - ffmpeg: ${ffmpegVer}`);
    } catch (err) {
      console.error('  - ffmpeg: erro ao verificar:', err.message);
    }
  }
}

main().catch((err) => {
  console.error('[VeloDrop] Erro na instalação dos motores:', err.message);
  process.exit(1);
});
