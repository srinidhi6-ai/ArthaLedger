'use strict';

const { app, BrowserWindow, session, shell, dialog } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');

const APP_TITLE = 'ArthaLedger';
const DEFAULT_PORT = 3000;
let cleanUserAgent = '';

let mainWindow = null;
let serverProcess = null;
let serverUrl = '';

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

function parseEnvFile(filePath) {
  const result = {};
  if (!fs.existsSync(filePath)) return result;
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (key) result[key] = val;
    }
  } catch {
    // Ignore unreadable .env files
  }
  return result;
}

function loadDesktopConfig() {
  const configPath = path.join(__dirname, 'config.json');
  if (fs.existsSync(configPath)) {
    try {
      return JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch {
      return {};
    }
  }
  return {};
}

function findAvailablePort(preferredPort) {
  return new Promise((resolve, reject) => {
    const tester = net.createServer();
    tester.once('error', () => {
      const fallback = net.createServer();
      fallback.once('error', reject);
      fallback.listen(0, '0.0.0.0', () => {
        const addr = fallback.address();
        const port = typeof addr === 'object' && addr ? addr.port : preferredPort + 1;
        fallback.close(() => resolve(port));
      });
    });
    tester.listen(preferredPort, '0.0.0.0', () => {
      tester.close(() => resolve(preferredPort));
    });
  });
}

function waitForServer(url, timeoutMs = 20000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.get(url, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() - start >= timeoutMs) {
          reject(new Error('Timed out waiting for ArthaLedger server to start.'));
          return;
        }
        setTimeout(check, 250);
      });
      req.setTimeout(1500, () => {
        req.destroy();
      });
    };
    check();
  });
}

function resolveServerPaths() {
  if (app.isPackaged) {
    return {
      serverEntry: path.join(process.resourcesPath, 'app-server', 'server.mjs'),
      appServerDir: path.join(process.resourcesPath, 'app-server'),
    };
  }
  return {
    serverEntry: path.join(__dirname, '..', 'build-electron', 'server.mjs'),
    appServerDir: path.join(__dirname, '..', 'build-electron'),
  };
}

function getCleanChromeUserAgent(rawUa) {
  return String(rawUa || '')
    .replace(/\s+Electron\/[\d.]+/i, '')
    .replace(/\s+ArthaLedger\/[\d.]+/i, '')
    .trim();
}

function isAllowedAuthPopupUrl(targetUrl, originUrl, frameName) {
  if (!targetUrl || targetUrl === 'about:blank' || targetUrl.startsWith('about:blank#')) {
    return true;
  }
  if (frameName && /firebaseauth/i.test(frameName)) {
    return true;
  }
  try {
    const parsed = new URL(targetUrl);
    if (originUrl && targetUrl.startsWith(originUrl)) return true;
    if (parsed.pathname.includes('/__/auth/')) return true;
    const host = parsed.hostname.toLowerCase();
    const isGoogleHost = /^(?:[a-z0-9-]+\.)*google\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(host);
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      isGoogleHost ||
      host === 'accounts.youtube.com' ||
      host.endsWith('.firebaseapp.com') ||
      host.endsWith('.web.app') ||
      host.endsWith('.googleapis.com') ||
      host.endsWith('.googleusercontent.com') ||
      host.endsWith('.gstatic.com')
    );
  } catch {
    return false;
  }
}

function openExternalSafely(targetUrl) {
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      void shell.openExternal(targetUrl);
    }
  } catch {
    // Ignore invalid URLs
  }
}

async function startLocalServer() {
  const { serverEntry, appServerDir } = resolveServerPaths();
  if (!fs.existsSync(serverEntry)) {
    throw new Error(`Bundled server not found at ${serverEntry}. Rebuild using build-windows.bat.`);
  }

  const port = await findAvailablePort(DEFAULT_PORT);
  const exeDir = path.dirname(app.getPath('exe'));
  const userDataDir = app.getPath('userData');
  const envFromUser = parseEnvFile(path.join(userDataDir, '.env'));
  const envFromExeDir = parseEnvFile(path.join(exeDir, '.env'));
  const envFromProject = app.isPackaged ? {} : parseEnvFile(path.join(__dirname, '..', '.env'));

  const childEnv = {
    ...process.env,
    ...envFromProject,
    ...envFromUser,
    ...envFromExeDir,
    NODE_ENV: 'production',
    PORT: String(port),
    ELECTRON_RUN_AS_NODE: '1',
  };

  serverProcess = spawn(process.execPath, [serverEntry], {
    cwd: appServerDir,
    env: childEnv,
    stdio: 'ignore',
    windowsHide: true,
  });

  serverProcess.on('error', (err) => {
    console.error('Failed to spawn local server:', err);
  });

  const url = `http://localhost:${port}`;
  await waitForServer(url);
  return url;
}

function stopLocalServer() {
  if (!serverProcess) return;
  try {
    serverProcess.kill();
  } catch {
    // Already exited
  }
  serverProcess = null;
}

async function createMainWindow() {
  const config = loadDesktopConfig();
  const remoteUrl = process.env.ARTHALEDGER_REMOTE_URL || config.remoteUrl || '';

  if (remoteUrl && /^https?:\/\//i.test(remoteUrl)) {
    serverUrl = remoteUrl;
  } else {
    serverUrl = await startLocalServer();
  }

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: APP_TITLE,
    autoHideMenuBar: true,
    backgroundColor: '#f8fafc',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  if (cleanUserAgent) {
    mainWindow.webContents.setUserAgent(cleanUserAgent);
  }

  mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (isAllowedAuthPopupUrl(url, serverUrl, frameName)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 540,
          height: 700,
          autoHideMenuBar: true,
          show: true,
          backgroundColor: '#ffffff',
        },
      };
    }
    openExternalSafely(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('did-create-window', (childWindow) => {
    childWindow.setMenuBarVisibility(false);
    childWindow.focus();
    childWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
      if (isAllowedAuthPopupUrl(url, serverUrl, frameName)) {
        return { action: 'allow' };
      }
      openExternalSafely(url);
      return { action: 'deny' };
    });
    childWindow.webContents.on('will-navigate', (event, targetUrl) => {
      if (!isAllowedAuthPopupUrl(targetUrl, serverUrl)) {
        event.preventDefault();
        openExternalSafely(targetUrl);
      }
    });
    childWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl) => {
      if (errorCode !== -3) {
        console.error('Auth popup load error:', errorCode, errorDescription, validatedUrl);
      }
    });
  });

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!targetUrl.startsWith(serverUrl) && !isAllowedAuthPopupUrl(targetUrl, serverUrl)) {
      event.preventDefault();
      openExternalSafely(targetUrl);
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(serverUrl);
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  try {
    cleanUserAgent = getCleanChromeUserAgent(session.defaultSession.getUserAgent());
    if (cleanUserAgent) {
      session.defaultSession.setUserAgent(cleanUserAgent);
    }

    // Preserve window.opener across Google/Firebase OAuth popup redirects inside Electron
    session.defaultSession.webRequest.onHeadersReceived(
      {
        urls: [
          'http://localhost:*/*',
          'http://127.0.0.1:*/*',
          'https://*.firebaseapp.com/__/auth/*',
          'https://*.web.app/__/auth/*',
          'https://accounts.google.com/*',
        ],
      },
      (details, callback) => {
        const responseHeaders = { ...(details.responseHeaders || {}) };
        for (const key of Object.keys(responseHeaders)) {
          if (key.toLowerCase() === 'cross-origin-opener-policy') {
            delete responseHeaders[key];
          }
        }
        responseHeaders['Cross-Origin-Opener-Policy'] = ['unsafe-none'];
        callback({ responseHeaders });
      },
    );

    await createMainWindow();
  } catch (err) {
    dialog.showErrorBox(
      `${APP_TITLE} Startup Error`,
      err instanceof Error ? err.message : String(err),
    );
    stopLocalServer();
    app.quit();
  }
});

app.on('before-quit', () => {
  stopLocalServer();
});

app.on('window-all-closed', () => {
  stopLocalServer();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
