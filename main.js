// Topping Control: a tiny window around TOPPING Home WEB (https://home.toppingaudio.com)
// It uses Electron's built-in Chromium so the page can talk to the DAC over USB,
// without installing a full web browser.

const { app, BrowserWindow, Menu, dialog, shell, session } = require('electron');
const fs = require('fs');
const path = require('path');
const USB_HOOK = require('./usb-logger-hook');

const HOME_URL = 'https://home.toppingaudio.com/';
const TRUSTED_HOST_SUFFIX = 'toppingaudio.com';

function isTrusted(urlOrOrigin) {
  try {
    const host = new URL(urlOrOrigin).hostname;
    return host === TRUSTED_HOST_SUFFIX || host.endsWith('.' + TRUSTED_HOST_SUFFIX);
  } catch {
    return false;
  }
}

// Ask the user which device to connect to (or pick automatically if there is only one).
async function chooseDevice(win, kind, devices, labelOf, idOf) {
  if (!devices || devices.length === 0) {
    await dialog.showMessageBox(win, {
      type: 'warning',
      title: 'No device found',
      message: `No ${kind} device was found.`,
      detail: 'Check that the DX5 II is switched on and connected to this PC with the USB cable, then try again.',
    });
    return '';
  }
  if (devices.length === 1) return idOf(devices[0]);

  const labels = devices.map(labelOf);
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    title: 'Choose a device',
    message: 'Which device do you want to connect to?',
    buttons: [...labels, 'Cancel'],
    cancelId: labels.length,
    noLink: true,
  });
  return response < labels.length ? idOf(devices[response]) : '';
}

function hexId(n) {
  return typeof n === 'number' ? n.toString(16).padStart(4, '0') : '?';
}

function setUpDeviceAccess(win) {
  const ses = session.defaultSession;

  // Allow USB/HID/serial access only for Topping's own site.
  ses.setPermissionCheckHandler((_wc, _permission, requestingOrigin) => isTrusted(requestingOrigin));
  ses.setPermissionRequestHandler((wc, _permission, callback) => {
    callback(isTrusted(wc.getURL()));
  });
  ses.setDevicePermissionHandler((details) => isTrusted(details.origin));

  // USB audio devices are "protected" by default; let Topping's site reach them.
  if (typeof ses.setUSBProtectedClassesHandler === 'function') {
    ses.setUSBProtectedClassesHandler((details) =>
      isTrusted(details.origin || '') ? [] : details.protectedClasses
    );
  }

  // WebHID
  ses.on('select-hid-device', (event, details, callback) => {
    event.preventDefault();
    chooseDevice(
      win, 'USB (HID)', details.deviceList,
      (d) => `${d.name || 'Unknown device'} (${hexId(d.vendorId)}:${hexId(d.productId)})`,
      (d) => d.deviceId
    ).then(callback);
  });

  // WebUSB
  ses.on('select-usb-device', (event, details, callback) => {
    event.preventDefault();
    chooseDevice(
      win, 'USB', details.deviceList,
      (d) => `${d.productName || 'Unknown device'}${d.manufacturerName ? ' - ' + d.manufacturerName : ''}`,
      (d) => d.deviceId
    ).then(callback);
  });

  // Web Serial
  ses.on('select-serial-port', (event, portList, _wc, callback) => {
    event.preventDefault();
    chooseDevice(
      win, 'serial', portList,
      (p) => p.displayName || p.portName || 'Serial port',
      (p) => p.portId
    ).then(callback);
  });
}

function showLoadError(win, description) {
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Topping Control</title>
  <style>body{font-family:Segoe UI,Arial,sans-serif;background:#16181c;color:#e8e8e8;display:flex;
  align-items:center;justify-content:center;height:100vh;margin:0}div{max-width:420px;text-align:center}
  button{margin-top:16px;padding:8px 20px;font-size:14px;border:0;border-radius:6px;background:#3b82f6;color:#fff;cursor:pointer}</style>
  </head><body><div><h2>Couldn't reach Topping's site</h2>
  <p>Check your internet connection, then try again.</p><p style="opacity:.6;font-size:12px">${description}</p>
  <button onclick="location.href='${HOME_URL}'">Try again</button></div></body></html>`;
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
}

// ---------- USB logging (Tools menu) ----------
// Records the USB commands Topping's page sends, so device features can be
// reproduced outside the page (e.g. volume control from the tray).
let mainWindow = null;
let usbLogging = false;
let usbLogStream = null;
let markerCount = 0;
const usbLogPath = () => path.join(app.getPath('desktop'), 'Topping USB log.txt');

function writeLog(line) {
  if (usbLogStream) usbLogStream.write(line + '\n');
}

function injectUsbHook(wc) {
  if (!wc || wc.isDestroyed()) return;
  if (!isTrusted(wc.getURL())) return;
  wc.executeJavaScript(USB_HOOK, true).catch(() => {});
}

function setUsbLogging(on) {
  usbLogging = on;
  if (on) {
    usbLogStream = fs.createWriteStream(usbLogPath(), { flags: 'a' });
    writeLog(`\n===== Topping Control ${app.getVersion()} USB log started ${new Date().toISOString()} =====`);
    if (mainWindow) injectUsbHook(mainWindow.webContents);
  } else if (usbLogStream) {
    writeLog(`===== USB log stopped ${new Date().toISOString()} =====`);
    usbLogStream.end();
    usbLogStream = null;
  }
  Menu.setApplicationMenu(buildMenu());
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 800,
    minHeight: 600,
    title: 'Topping Control',
    backgroundColor: '#16181c',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  mainWindow = win;
  win.on('closed', () => { mainWindow = null; });
  setUpDeviceAccess(win);

  // USB logging: re-install the hooks on every page load, and copy tagged console lines to the log file.
  win.webContents.on('dom-ready', () => { if (usbLogging) injectUsbHook(win.webContents); });
  win.webContents.on('console-message', (event, _level, legacyMessage) => {
    const msg = (event && typeof event.message === 'string') ? event.message : legacyMessage;
    if (usbLogging && typeof msg === 'string' && msg.startsWith('[TOPPING-USB]')) writeLog(msg);
  });

  // Links that leave Topping's site open in your normal browser (e.g. Firefox).
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isTrusted(url)) return { action: 'allow' };
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!isTrusted(url) && !url.startsWith('data:')) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  win.webContents.on('did-fail-load', (_e, code, description, validatedURL, isMainFrame) => {
    if (isMainFrame && code !== -3 /* aborted */ && validatedURL.startsWith('http')) {
      showLoadError(win, `${description} (${code})`);
    }
  });

  win.loadURL(HOME_URL);
}

function buildMenu() {
  return Menu.buildFromTemplate([
    {
      label: 'View',
      submenu: [
        { label: 'Home', accelerator: 'Alt+Home', click: () => mainWindow && mainWindow.loadURL(HOME_URL) },
        { role: 'reload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Tools',
      submenu: [
        { label: 'Record USB log', type: 'checkbox', checked: usbLogging, click: (item) => setUsbLogging(item.checked) },
        {
          label: 'Add marker to log', accelerator: 'CmdOrCtrl+M', enabled: usbLogging,
          click: () => writeLog(`----- MARKER ${++markerCount} at ${new Date().toISOString()} -----`),
        },
        { label: 'Show log file', click: () => {
            if (fs.existsSync(usbLogPath())) shell.showItemInFolder(usbLogPath());
            else dialog.showMessageBox({ message: 'No log yet. Turn on "Record USB log" first.' });
          } },
      ],
    },
  ]);
}

// Only one copy of the app at a time; a second launch brings the existing window forward.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(buildMenu());
    createWindow();
  });
}

app.on('window-all-closed', () => { setUsbLogging(false); app.quit(); });
