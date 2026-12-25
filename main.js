// Topping Control
// - A window around TOPPING Home WEB (https://home.toppingaudio.com), using Electron's built-in
//   Chromium so the page can talk to the DAC over USB without installing a web browser.
// - A tray app that controls the DX5 II's own (hardware) volume from the media volume keys,
//   so a mouse thumb wheel set to "Volume control" changes the DAC instead of Windows.

const {
  app, BrowserWindow, Menu, Tray, dialog, shell, session, ipcMain, globalShortcut, nativeImage, screen, net,
} = require('electron');
const crypto = require('crypto');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const USB_HOOK = require('./usb-logger-hook');

const HOME_URL = 'https://home.toppingaudio.com/';
const TRUSTED_HOST_SUFFIX = 'toppingaudio.com';
const TOPPING_VENDOR_ID = 0x152a;
const MAX_ATTENUATION = 199;          // -99.5 dB, in 0.5 dB units
const START_HIDDEN = process.argv.includes('--hidden');
const UPDATE_REPO = 'rshields2004/topping-control';   // public repo; releases carry the installer

let mainWindow = null;
let bridgeWindow = null;
let osdWindow = null;
let tray = null;
let quitting = false;

// ---------- Settings ----------
const DEFAULT_SETTINGS = {
  stepDb: 0.5,            // how much one key press / wheel notch changes the volume
  loudestDb: -10,         // never go louder than this from the tray/keys (safety limit)
  mediaKeys: true,        // take over the keyboard volume keys while the DAC is connected
  extraHotkeys: false,    // also Ctrl+Alt+Up / Down / M
  showOsd: true,          // small on-screen volume pop-up
  startWithWindows: false,
  autoUpdate: true,       // check GitHub Releases for new versions
  trayHintShown: false,
};
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
let settings = { ...DEFAULT_SETTINGS };
function loadSettings() {
  try { settings = { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(settingsPath(), 'utf8')) }; } catch { /* first run */ }
}
function saveSettings() {
  try { fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2)); } catch { /* ignore */ }
}

// ---------- Helpers ----------
function isTrusted(urlOrOrigin) {
  try {
    const host = new URL(urlOrOrigin).hostname;
    return host === TRUSTED_HOST_SUFFIX || host.endsWith('.' + TRUSTED_HOST_SUFFIX);
  } catch {
    return false;
  }
}
// The hidden DAC bridge is a local file; it is the only file:// page this app loads.
const isLocalApp = (origin) => typeof origin === 'string' && origin.startsWith('file://');
const isToppingDevice = (dev) => dev && dev.vendorId === TOPPING_VENDOR_ID;
const unitsToDb = (u) => (u == null ? null : -u / 2);
const fmtDb = (u) => (u == null ? '--' : (u === 0 ? '0.0' : unitsToDb(u).toFixed(1)));
const hexId = (n) => (typeof n === 'number' ? n.toString(16).padStart(4, '0') : '?');

// ---------- Device access (USB / HID / serial) ----------
// Only Topping's site and this app's own bridge may use USB, and only Topping devices are offered.
async function chooseDevice(win, kind, devices, labelOf, idOf) {
  if (!devices || devices.length === 0) {
    await dialog.showMessageBox(win, {
      type: 'warning', title: 'No device found', message: `No Topping ${kind} device was found.`,
      detail: 'Check that the DX5 II is switched on and connected to this PC with the USB cable, then try again.',
    });
    return '';
  }
  if (devices.length === 1) return idOf(devices[0]);
  const labels = devices.map(labelOf);
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', title: 'Choose a device', message: 'Which device do you want to connect to?',
    buttons: [...labels, 'Cancel'], cancelId: labels.length, noLink: true,
  });
  return response < labels.length ? idOf(devices[response]) : '';
}

function setUpDeviceAccess() {
  const ses = session.defaultSession;

  ses.setPermissionCheckHandler((_wc, permission, origin) => {
    if (['hid', 'usb', 'serial'].includes(permission)) return isTrusted(origin) || isLocalApp(origin);
    return isTrusted(origin);
  });
  ses.setPermissionRequestHandler((wc, _permission, callback) => callback(isTrusted(wc.getURL())));
  ses.setDevicePermissionHandler((details) => {
    if (!(isTrusted(details.origin) || isLocalApp(details.origin))) return false;
    const dev = details.device || {};
    if (details.deviceType === 'serial') return dev.usbVendorId === TOPPING_VENDOR_ID;
    return isToppingDevice(dev);
  });
  if (typeof ses.setUSBProtectedClassesHandler === 'function') {
    ses.setUSBProtectedClassesHandler((d) => (isTrusted(d.origin || '') ? [] : d.protectedClasses));
  }

  ses.on('select-hid-device', (event, details, callback) => {
    event.preventDefault();
    chooseDevice(mainWindow, 'USB', (details.deviceList || []).filter(isToppingDevice),
      (d) => `${d.name || 'Topping device'} (${hexId(d.vendorId)}:${hexId(d.productId)})`, (d) => d.deviceId)
      .then(callback);
  });
  ses.on('select-usb-device', (event, details, callback) => {
    event.preventDefault();
    chooseDevice(mainWindow, 'USB', (details.deviceList || []).filter(isToppingDevice),
      (d) => d.productName || 'Topping device', (d) => d.deviceId).then(callback);
  });
  ses.on('select-serial-port', (event, portList, _wc, callback) => {
    event.preventDefault();
    chooseDevice(mainWindow, 'serial', (portList || []).filter((p) => parseInt(p.vendorId, 16) === TOPPING_VENDOR_ID),
      (p) => p.displayName || p.portName || 'Serial port', (p) => p.portId).then(callback);
  });
}

// ---------- USB logging (Tools menu) ----------
// Records the USB commands Topping's page sends, to work out how device features are controlled.
let usbLogging = false;
let usbLogStream = null;
let markerCount = 0;
const usbLogPath = () => path.join(app.getPath('desktop'), 'Topping USB log.txt');
function writeLog(line) { if (usbLogStream) usbLogStream.write(line + '\n'); }
function injectUsbHook(wc) {
  if (wc && !wc.isDestroyed() && isTrusted(wc.getURL())) wc.executeJavaScript(USB_HOOK, true).catch(() => {});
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
  Menu.setApplicationMenu(buildAppMenu());
}

// ---------- Control panel window ----------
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

function showControlPanel() {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  const win = new BrowserWindow({
    width: 1200, height: 820, minWidth: 800, minHeight: 600,
    title: 'Topping Control', backgroundColor: '#16181c', autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  mainWindow = win;

  // Closing the window keeps the app running in the tray (so the volume keys keep working).
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (!settings.trayHintShown && tray) {
      tray.displayBalloon({
        iconType: 'info', title: 'Topping Control is still running',
        content: 'Volume control keeps working from the tray. Right-click the speaker icon to open it again or quit.',
      });
      settings.trayHintShown = true; saveSettings();
    }
  });
  win.on('closed', () => { mainWindow = null; });

  win.webContents.on('dom-ready', () => { if (usbLogging) injectUsbHook(win.webContents); });
  win.webContents.on('console-message', (...args) => {
    const msg = args[0] && typeof args[0].message === 'string' ? args[0].message : args[2];
    if (usbLogging && typeof msg === 'string' && msg.startsWith('[TOPPING-USB]')) writeLog(msg);
  });

  // Links that leave Topping's site open in the normal browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isTrusted(url)) return { action: 'allow' };
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!isTrusted(url) && !url.startsWith('data:')) { event.preventDefault(); shell.openExternal(url); }
  });
  win.webContents.on('did-fail-load', (_e, code, description, validatedURL, isMainFrame) => {
    if (isMainFrame && code !== -3 && validatedURL.startsWith('http')) showLoadError(win, `${description} (${code})`);
  });

  win.loadURL(HOME_URL);
}

// ---------- DAC bridge (hidden window that talks to the DX5 II) ----------
const dac = { connected: false, volume: null, muted: false, name: null };
let lastLocalCommand = 0;

function createBridge() {
  bridgeWindow = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'bridge-preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false,
    },
  });
  bridgeWindow.loadFile(path.join(__dirname, 'volume-bridge.html'));
  bridgeWindow.on('closed', () => { bridgeWindow = null; if (!quitting) setTimeout(createBridge, 1000); });
}

function dacCommand(c) {
  if (!bridgeWindow) return;
  lastLocalCommand = Date.now();
  bridgeWindow.webContents.send('bridge:command', {
    ...c, min: Math.round(-settings.loudestDb * 2), max: MAX_ATTENUATION,
  });
}
const volumeUp = () => dacCommand({ type: 'step', delta: Math.round(settings.stepDb * 2) });
const volumeDown = () => dacCommand({ type: 'step', delta: -Math.round(settings.stepDb * 2) });
const toggleMute = () => dacCommand({ type: 'toggleMute' });

ipcMain.on('bridge:log', (_e, msg) => console.log('[bridge]', msg));
ipcMain.on('bridge:status', (_e, s) => {
  const wasConnected = dac.connected;
  const changed = s.volume !== dac.volume || s.muted !== dac.muted;
  Object.assign(dac, s);
  if (wasConnected !== dac.connected) updateHotkeys();
  updateTray();
  if (changed && Date.now() - lastLocalCommand < 1500) showOsd();
});

// ---------- Hotkeys ----------
// Media volume keys are only taken over while the DAC is connected, so Windows volume
// still works normally when it isn't.
function updateHotkeys() {
  globalShortcut.unregisterAll();
  if (!dac.connected) return;
  const failed = [];
  const reg = (accel, fn) => { if (!globalShortcut.register(accel, fn)) failed.push(accel); };
  if (settings.mediaKeys) {
    reg('VolumeUp', volumeUp);
    reg('VolumeDown', volumeDown);
    reg('VolumeMute', toggleMute);
  }
  if (settings.extraHotkeys) {
    reg('CommandOrControl+Alt+Up', volumeUp);
    reg('CommandOrControl+Alt+Down', volumeDown);
    reg('CommandOrControl+Alt+M', toggleMute);
  }
  if (failed.length && tray) {
    tray.displayBalloon({
      iconType: 'warning', title: 'Some volume keys are in use',
      content: `Another app is already using: ${failed.join(', ')}.`,
    });
  }
}

// ---------- On-screen volume pop-up ----------
let osdTimer = null;
function showOsd() {
  if (!settings.showOsd || dac.volume == null) return;
  const minUnits = Math.round(-settings.loudestDb * 2);
  const quietest = 120; // -60 dB = empty bar
  const pct = Math.max(0, Math.min(100, ((quietest - dac.volume) / (quietest - minUnits)) * 100));
  const hash = encodeURIComponent(`${fmtDb(dac.volume)}|${pct.toFixed(0)}|${dac.muted ? 1 : 0}`);

  if (!osdWindow) {
    osdWindow = new BrowserWindow({
      width: 320, height: 64, frame: false, transparent: true, resizable: false, movable: false,
      focusable: false, skipTaskbar: true, alwaysOnTop: true, show: false, hasShadow: false,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    osdWindow.setAlwaysOnTop(true, 'screen-saver');
    osdWindow.setIgnoreMouseEvents(true);
    osdWindow.on('closed', () => { osdWindow = null; });
    osdWindow.loadFile(path.join(__dirname, 'osd.html'), { hash: decodeURIComponent(hash) });
  } else {
    osdWindow.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`).catch(() => {});
  }
  const wa = screen.getPrimaryDisplay().workArea;
  osdWindow.setBounds({ x: Math.round(wa.x + (wa.width - 320) / 2), y: wa.y + wa.height - 64 - 48, width: 320, height: 64 });
  osdWindow.showInactive();
  clearTimeout(osdTimer);
  osdTimer = setTimeout(() => { if (osdWindow) osdWindow.hide(); }, 1400);
}


// ---------- Updates (GitHub Releases) ----------
// Checks the latest release on GitHub, downloads its installer, verifies it, and runs it
// silently. The installer replaces the app and reopens it.
const update = { state: 'idle', latest: null, file: null, progress: 0, error: null };

function compareVersions(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0); }
  return 0;
}

async function fetchLatestRelease() {
  const res = await net.fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': `Topping-Control/${app.getVersion()}` },
  });
  if (res.status === 404) return null; // no releases yet (or the repo isn't public)
  if (!res.ok) throw new Error(`GitHub returned ${res.status}`);
  const rel = await res.json();
  const asset = (rel.assets || []).find((a) => /^Topping-Control-Setup-.*\.exe$/i.test(a.name));
  return asset ? { version: String(rel.tag_name).replace(/^v/, ''), notes: rel.body || '', url: rel.html_url, asset } : null;
}

async function downloadInstaller(rel) {
  const dest = path.join(app.getPath('temp'), rel.asset.name);
  const res = await net.fetch(rel.asset.browser_download_url, { headers: { 'User-Agent': 'Topping-Control' } });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
  const total = rel.asset.size || Number(res.headers.get('content-length')) || 0;
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(dest);
  const reader = res.body.getReader();
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    hash.update(value);
    if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
    received += value.length;
    if (total) { update.progress = Math.round((received / total) * 100); updateTray(); }
  }
  await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
  if (total && received !== total) throw new Error('Download was incomplete');
  // GitHub publishes a SHA-256 for each release file; check it when it's there.
  const digest = rel.asset.digest && String(rel.asset.digest).replace(/^sha256:/, '');
  if (digest && digest !== hash.digest('hex')) { fs.rmSync(dest, { force: true }); throw new Error('Downloaded file failed its integrity check'); }
  return dest;
}

function installUpdate() {
  if (!update.file || !fs.existsSync(update.file)) return;
  // /S = silent; the installer closes this app, updates it and starts the new version.
  spawn(update.file, ['/S'], { detached: true, stdio: 'ignore' }).unref();
  quitting = true;
  app.quit();
}

async function askToInstall() {
  const { response } = await dialog.showMessageBox({
    type: 'info', title: 'Update ready',
    message: `Topping Control ${update.latest.version} is ready to install.`,
    detail: `You have ${app.getVersion()}. The app will close for a few seconds and reopen.` +
      (update.latest.notes ? `\n\nWhat's new:\n${update.latest.notes.slice(0, 600)}` : ''),
    buttons: ['Install now', 'Later'], defaultId: 0, cancelId: 1, noLink: true,
  });
  if (response === 0) installUpdate();
}

async function checkForUpdates({ manual = false } = {}) {
  if (update.state === 'checking' || update.state === 'downloading') return;
  if (update.state === 'ready') { await askToInstall(); return; }
  update.state = 'checking'; update.error = null; updateTray();
  try {
    const rel = await fetchLatestRelease();
    if (!rel || compareVersions(rel.version, app.getVersion()) <= 0) {
      update.state = 'idle'; updateTray();
      if (manual) {
        dialog.showMessageBox({
          type: 'info', title: 'No updates',
          message: rel ? `You're on the latest version (${app.getVersion()}).` : 'No releases found.',
          detail: rel ? '' : `Check that github.com/${UPDATE_REPO} is public and has a release with the installer attached.`,
        });
      }
      return;
    }
    update.latest = rel; update.state = 'downloading'; update.progress = 0; updateTray();
    update.file = await downloadInstaller(rel);
    update.state = 'ready'; updateTray();
    if (manual) await askToInstall();
    else if (tray) tray.displayBalloon({ iconType: 'info', title: `Update ${rel.version} ready`, content: 'Click here to install it now, or install later from the tray menu.' });
  } catch (err) {
    update.state = 'idle'; update.error = String(err.message || err); updateTray();
    if (manual) dialog.showMessageBox({ type: 'error', title: 'Update check failed', message: "Couldn't check for updates.", detail: update.error });
  }
}

function startAutoUpdates() {
  setTimeout(() => { if (settings.autoUpdate) checkForUpdates(); }, 20 * 1000);
  setInterval(() => { if (settings.autoUpdate) checkForUpdates(); }, 6 * 60 * 60 * 1000);
}

function updateMenuItem() {
  switch (update.state) {
    case 'checking': return { label: 'Checking for updates...', enabled: false };
    case 'downloading': return { label: `Downloading ${update.latest.version}... ${update.progress}%`, enabled: false };
    case 'ready': return { label: `Install update ${update.latest.version}`, click: askToInstall };
    default: return { label: 'Check for updates', click: () => checkForUpdates({ manual: true }) };
  }
}

// ---------- Tray ----------
function setSetting(key, value) {
  settings[key] = value;
  saveSettings();
  if (key === 'mediaKeys' || key === 'extraHotkeys') updateHotkeys();
  if (key === 'startWithWindows') {
    app.setLoginItemSettings({ openAtLogin: value, args: ['--hidden'] });
  }
  updateTray();
}

function buildTrayMenu() {
  const status = dac.connected
    ? `${dac.name || 'DX5 II'}: ${dac.muted ? 'Muted' : fmtDb(dac.volume) + ' dB'}`
    : 'DAC not connected';
  const radio = (label, key, value) => ({
    label, type: 'radio', checked: settings[key] === value, click: () => setSetting(key, value),
  });
  return Menu.buildFromTemplate([
    { label: status, enabled: false },
    { type: 'separator' },
    { label: 'Volume up', enabled: dac.connected, click: volumeUp },
    { label: 'Volume down', enabled: dac.connected, click: volumeDown },
    { label: 'Mute', type: 'checkbox', checked: !!dac.muted, enabled: dac.connected, click: toggleMute },
    { type: 'separator' },
    { label: 'Open Topping Control', click: showControlPanel },
    updateMenuItem(),
    {
      label: 'Settings',
      submenu: [
        { label: 'Use keyboard / mouse volume keys', type: 'checkbox', checked: settings.mediaKeys, click: (i) => setSetting('mediaKeys', i.checked) },
        { label: 'Also use Ctrl+Alt+Up / Down / M', type: 'checkbox', checked: settings.extraHotkeys, click: (i) => setSetting('extraHotkeys', i.checked) },
        { label: 'Show volume pop-up', type: 'checkbox', checked: settings.showOsd, click: (i) => setSetting('showOsd', i.checked) },
        { type: 'separator' },
        {
          label: 'Step size',
          submenu: [radio('0.5 dB', 'stepDb', 0.5), radio('1 dB', 'stepDb', 1), radio('2 dB', 'stepDb', 2)],
        },
        {
          label: 'Loudest allowed',
          submenu: [
            radio('0 dB (no limit)', 'loudestDb', 0), radio('-5 dB', 'loudestDb', -5), radio('-10 dB', 'loudestDb', -10),
            radio('-15 dB', 'loudestDb', -15), radio('-20 dB', 'loudestDb', -20), radio('-25 dB', 'loudestDb', -25),
          ],
        },
        { type: 'separator' },
        { label: 'Start with Windows', type: 'checkbox', checked: settings.startWithWindows, click: (i) => setSetting('startWithWindows', i.checked) },
        { label: 'Check for updates automatically', type: 'checkbox', checked: settings.autoUpdate, click: (i) => setSetting('autoUpdate', i.checked) },
      ],
    },
    { type: 'separator' },
    { label: `Version ${app.getVersion()}`, enabled: false },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]);
}

function updateTray() {
  if (!tray) return;
  tray.setToolTip(dac.connected
    ? `Topping Control - ${dac.muted ? 'Muted' : fmtDb(dac.volume) + ' dB'}`
    : 'Topping Control - DAC not connected');
  tray.setContextMenu(buildTrayMenu());
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png'));
  tray = new Tray(icon);
  tray.on('click', showControlPanel);
  tray.on('balloon-click', () => { if (update.state === 'ready') askToInstall(); });
  updateTray();
}

// ---------- App menu (control panel window) ----------
function buildAppMenu() {
  return Menu.buildFromTemplate([
    {
      label: 'View',
      submenu: [
        { label: 'Home', accelerator: 'Alt+Home', click: () => mainWindow && mainWindow.loadURL(HOME_URL) },
        { role: 'reload' },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { label: 'Close window (keep running in tray)', accelerator: 'CmdOrCtrl+W', click: () => mainWindow && mainWindow.close() },
        { label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => { quitting = true; app.quit(); } },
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
        {
          label: 'Show log file',
          click: () => {
            if (fs.existsSync(usbLogPath())) shell.showItemInFolder(usbLogPath());
            else dialog.showMessageBox({ message: 'No log yet. Turn on "Record USB log" first.' });
          },
        },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Check for updates', click: () => checkForUpdates({ manual: true }) },
        { label: 'Project page on GitHub', click: () => shell.openExternal(`https://github.com/${UPDATE_REPO}`) },
        { type: 'separator' },
        { label: `Topping Control ${app.getVersion()}`, enabled: false },
      ],
    },
  ]);
}

// ---------- Start-up ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showControlPanel);
  app.whenReady().then(() => {
    app.setAppUserModelId('com.rshields.toppingcontrol');
    loadSettings();
    setUpDeviceAccess();
    Menu.setApplicationMenu(buildAppMenu());
    createTray();
    createBridge();
    startAutoUpdates();
    if (!START_HIDDEN) showControlPanel();
  });
}

app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => { globalShortcut.unregisterAll(); setUsbLogging(false); });
// Keep running in the tray when all windows are closed.
app.on('window-all-closed', () => { /* stay in the tray */ });
