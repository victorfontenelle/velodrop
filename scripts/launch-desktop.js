import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.VELODROP_PORT || 3847);
const APP_URL = `http://127.0.0.1:${PORT}`;

async function isServerAlive() {
  try {
    const res = await fetch(`${APP_URL}/api/health`, { signal: AbortSignal.timeout(1200) });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForServer(timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await isServerAlive()) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

function findAppBrowser() {
  const candidates = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe')
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

async function main() {
  const alreadyRunning = await isServerAlive();

  if (!alreadyRunning) {
    const serverScript = path.join(ROOT_DIR, 'server', 'index.js');
    const serverProc = spawn(process.execPath, [serverScript], {
      cwd: ROOT_DIR,
      detached: true,
      windowsHide: true,
      stdio: 'ignore'
    });
    serverProc.unref();

    const ok = await waitForServer(10000);
    if (!ok) {
      console.error('[VeloDrop] O servidor local não respondeu a tempo.');
      process.exit(1);
    }
  }

  const browser = findAppBrowser();
  if (browser) {
    spawn(browser, [`--app=${APP_URL}`, '--window-size=1160,840'], {
      detached: true,
      stdio: 'ignore'
    }).unref();
  } else {
    spawn('cmd.exe', ['/c', 'start', '', APP_URL], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore'
    }).unref();
  }
}

main();
