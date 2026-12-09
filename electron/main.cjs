const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, dialog, shell, Menu } = require('electron');

let mainWindow = null;
let serverHandle = null;

// Garante apenas uma instância aberta do VeloDrop
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

function createDesktopBridge() {
  return {
    async pickFolder(initialDir) {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Escolha a pasta de downloads do VeloDrop',
        defaultPath: initialDir && fs.existsSync(initialDir) ? initialDir : app.getPath('downloads'),
        properties: ['openDirectory', 'createDirectory']
      });
      if (result.canceled || !result.filePaths?.length) return null;
      return result.filePaths[0];
    },

    async openFolder(targetPath) {
      if (!targetPath) throw new Error('Caminho inválido.');
      const resolved = path.resolve(targetPath);

      if (!fs.existsSync(resolved)) {
        const parent = path.dirname(resolved);
        if (fs.existsSync(parent)) {
          await shell.openPath(parent);
          return { opened: parent, selected: false };
        }
        throw new Error('Arquivo ou pasta não encontrado no disco.');
      }

      if (fs.statSync(resolved).isFile()) {
        shell.showItemInFolder(resolved);
        return { opened: resolved, selected: true };
      }

      await shell.openPath(resolved);
      return { opened: resolved, selected: false };
    },

    async openFile(filePath) {
      if (!filePath) throw new Error('Arquivo inválido.');
      const resolved = path.resolve(filePath);
      if (!fs.existsSync(resolved)) {
        throw new Error('O arquivo não existe mais no disco.');
      }
      const errMsg = await shell.openPath(resolved);
      if (errMsg) {
        throw new Error(`Não foi possível abrir o arquivo: ${errMsg}`);
      }
      return { opened: resolved };
    }
  };
}

function getIconPath() {
  const candidates = [
    path.join(__dirname, '..', 'build', 'icon.ico'),
    path.join(process.resourcesPath || '', 'build', 'icon.ico'),
    path.join(__dirname, '..', 'build', 'icon.png')
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}

async function createMainWindow(appUrl) {
  Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    width: 1180,
    height: 850,
    minWidth: 760,
    minHeight: 620,
    title: 'VeloDrop — Downloader de Vídeos e Áudio',
    backgroundColor: '#08090e',
    icon: getIconPath(),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  // Links externos abrem no navegador padrão do usuário
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(appUrl);
}

async function bootstrap() {
  try {
    // Configura diretórios graváveis e binários empacotados ANTES de importar o servidor ESM
    process.env.VELODROP_DATA_DIR = path.join(app.getPath('userData'), 'data');
    process.env.VELODROP_BUNDLED_BIN_DIR = app.isPackaged
      ? path.join(process.resourcesPath, 'bin')
      : path.join(__dirname, '..', 'bin');

    const serverEntryUrl = pathToFileURL(path.join(__dirname, '..', 'server', 'index.js')).href;
    const { startServer } = await import(serverEntryUrl);

    // Porta 0 = OS escolhe uma porta livre automaticamente (zero conflitos)
    serverHandle = await startServer({
      port: 0,
      desktopBridge: createDesktopBridge()
    });

    await createMainWindow(serverHandle.url);
  } catch (err) {
    dialog.showErrorBox(
      'Erro ao iniciar o VeloDrop',
      `Não foi possível inicializar o aplicativo:\n\n${err?.stack || err?.message || String(err)}`
    );
    app.quit();
  }
}

app.whenReady().then(bootstrap);

app.on('window-all-closed', async () => {
  if (serverHandle) {
    const handle = serverHandle;
    serverHandle = null;
    try {
      await handle.close();
    } catch {
      // ignore
    }
  }
  app.quit();
});

app.on('before-quit', () => {
  if (serverHandle) {
    const handle = serverHandle;
    serverHandle = null;
    handle.close().catch(() => {});
  }
});
