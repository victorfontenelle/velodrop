import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '..');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

// No Electron empacotado, dados graváveis ficam em AppData (VELODROP_DATA_DIR)
// e binários iniciais ficam em resources/bin (VELODROP_BUNDLED_BIN_DIR).
export const DATA_DIR = process.env.VELODROP_DATA_DIR
  ? path.resolve(process.env.VELODROP_DATA_DIR)
  : path.join(ROOT_DIR, 'data');

export const BUNDLED_BIN_DIR = process.env.VELODROP_BUNDLED_BIN_DIR
  ? path.resolve(process.env.VELODROP_BUNDLED_BIN_DIR)
  : path.join(ROOT_DIR, 'bin');

// Atualizações do yt-dlp no app instalado ficam em uma pasta sempre gravável (sem precisar de Admin)
export const USER_BIN_DIR = process.env.VELODROP_DATA_DIR
  ? path.join(DATA_DIR, 'bin')
  : BUNDLED_BIN_DIR;

export const BIN_DIR = BUNDLED_BIN_DIR;

export function getYtDlpPath() {
  const userUpdated = path.join(USER_BIN_DIR, 'yt-dlp.exe');
  if (fs.existsSync(userUpdated)) return userUpdated;
  return path.join(BUNDLED_BIN_DIR, 'yt-dlp.exe');
}

export function getYtDlpUpdateTargetPath() {
  return path.join(USER_BIN_DIR, 'yt-dlp.exe');
}

export function getFfmpegDir() {
  if (fs.existsSync(path.join(USER_BIN_DIR, 'ffmpeg.exe'))) return USER_BIN_DIR;
  return BUNDLED_BIN_DIR;
}

export function getFfmpegPath() {
  return path.join(getFfmpegDir(), 'ffmpeg.exe');
}

export function getFfprobePath() {
  return path.join(getFfmpegDir(), 'ffprobe.exe');
}

export const SETTINGS_PATH = path.join(DATA_DIR, 'settings.json');
export const HISTORY_PATH = path.join(DATA_DIR, 'history.json');
export const COOKIES_PATH = path.join(DATA_DIR, 'cookies.txt');

export const DEFAULT_PORT = Number(process.env.VELODROP_PORT || 3847);

export const DEFAULT_SETTINGS = {
  downloadDir: path.join(os.homedir(), 'Downloads', 'VeloDrop'),
  defaultMode: 'video',
  defaultResolution: '1080',
  audioFormat: 'mp3',
  audioQuality: '320',
  compatibilityMp4: true,
  removeWatermark: true,
  embedThumbnail: true,
  embedMetadata: true,
  embedSubtitles: false,
  subtitleLangs: 'pt,pt-BR,en',
  cookieSource: 'none',
  concurrentDownloads: 2,
  concurrentFragments: 4,
  theme: 'dark',
  autoCheckUpdates: true
};

export function ensureDirectories() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(USER_BIN_DIR, { recursive: true });
}

function writeJsonAtomic(filePath, data) {
  ensureDirectories();
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function loadSettings() {
  ensureDirectories();
  try {
    if (fs.existsSync(SETTINGS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'));
      const merged = { ...DEFAULT_SETTINGS, ...parsed };
      if (!merged.downloadDir || typeof merged.downloadDir !== 'string') {
        merged.downloadDir = DEFAULT_SETTINGS.downloadDir;
      }
      return merged;
    }
  } catch {
    // Fallback to defaults
  }
  saveSettings(DEFAULT_SETTINGS);
  return { ...DEFAULT_SETTINGS };
}

export function saveSettings(partialOrFull) {
  const current = fs.existsSync(SETTINGS_PATH)
    ? (() => {
        try {
          return { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')) };
        } catch {
          return { ...DEFAULT_SETTINGS };
        }
      })()
    : { ...DEFAULT_SETTINGS };

  const next = { ...current, ...partialOrFull };
  next.concurrentDownloads = Math.min(4, Math.max(1, Number(next.concurrentDownloads) || 2));
  next.concurrentFragments = Math.min(8, Math.max(1, Number(next.concurrentFragments) || 4));
  if (!['none', 'file', 'firefox', 'edge', 'chrome', 'brave', 'opera'].includes(next.cookieSource)) {
    next.cookieSource = 'none';
  }
  if (!['mp3', 'm4a', 'wav', 'flac'].includes(next.audioFormat)) {
    next.audioFormat = 'mp3';
  }
  if (!['320', '256', '192', '128'].includes(String(next.audioQuality))) {
    next.audioQuality = '320';
  }
  next.audioQuality = String(next.audioQuality);

  writeJsonAtomic(SETTINGS_PATH, next);
  return next;
}

export function loadHistory() {
  ensureDirectories();
  try {
    if (fs.existsSync(HISTORY_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // Ignore corrupted history
  }
  return [];
}

export function saveHistory(items) {
  const trimmed = Array.isArray(items) ? items.slice(0, 200) : [];
  writeJsonAtomic(HISTORY_PATH, trimmed);
  return trimmed;
}

export function hasCookiesFile() {
  try {
    return fs.existsSync(COOKIES_PATH) && fs.statSync(COOKIES_PATH).size > 20;
  } catch {
    return false;
  }
}

export function getCookiesFileInfo() {
  if (!hasCookiesFile()) {
    return { exists: false, size: 0, updatedAt: null, domains: [] };
  }
  try {
    const stat = fs.statSync(COOKIES_PATH);
    const text = fs.readFileSync(COOKIES_PATH, 'utf8');
    const domainSet = new Set();
    for (const line of text.split(/\r?\n/)) {
      if (!line || line.startsWith('#')) continue;
      const parts = line.split('\t');
      if (parts.length >= 7) {
        const d = parts[0].replace(/^\./, '').toLowerCase();
        if (d.includes('youtube') || d.includes('google')) domainSet.add('YouTube');
        if (d.includes('instagram')) domainSet.add('Instagram');
        if (d.includes('tiktok')) domainSet.add('TikTok');
        if (d.includes('twitter') || d.includes('x.com')) domainSet.add('X/Twitter');
      }
    }
    return {
      exists: true,
      size: stat.size,
      updatedAt: stat.mtime.toISOString(),
      domains: Array.from(domainSet)
    };
  } catch {
    return { exists: false, size: 0, updatedAt: null, domains: [] };
  }
}
