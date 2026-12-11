const { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, nativeImage, Tray, Menu, safeStorage } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const fs = require('fs');
const crypto = require('crypto');
const { createBackup, parseBackup, saveBackup, backupKey } = require('./backup');
const { startupPath, setStartup, startupEnabled, migrateStartup } = require('./startup');

const dataDir = path.join(app.getPath('userData'), 'blueclip-data');
const imageDir = path.join(dataDir, 'images');
const dbFile = path.join(dataDir, 'history.json');
const settingsFile = path.join(dataDir, 'settings.json');
let mainWindow;
let tray;
let pollTimer;
let cleanupTimer;
let lastFingerprint = '';
let protectionKey = null;
const defaultShortcut = 'Control+1';
const shortcuts = [defaultShortcut, 'Control+Alt+V', 'off'];
let activeShortcut = null;
let shortcutUnavailable = false;
let previousForeground = null;
let windowsFocus;
let loginExecutable;
let backupBusy = false;

function ensureStorage() {
  fs.mkdirSync(imageDir, { recursive: true });
  if (!fs.existsSync(dbFile)) fs.writeFileSync(dbFile, '[]', 'utf8');
}

function readItems() {
  ensureStorage();
  if (!fs.existsSync(dbFile)) return [];
  const stored = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
  return stored.map(item => {
    if (!item.protected) return { permanent: false, note: '', masked: false, ...item };
    ensureProtectionKey();
    const privateData = JSON.parse(decryptBytes(Buffer.from(item.protectedData, 'base64')).toString('utf8'));
    const { protectedData, ...publicData } = item;
    return { permanent: false, note: '', masked: false, ...publicData, ...privateData, protected: true };
  });
}

function writeItems(items) {
  const stored = items.map(item => {
    const { filePath, imageDataUrl, ...publicData } = item;
    if (!item.protected) return publicData;
    if (!protectionKey) throw new Error('Windows账户的加密密钥当前不可用');
    const privateData = { content: item.content, note: item.note || '', fingerprint: item.fingerprint };
    const protectedData = encryptBytes(Buffer.from(JSON.stringify(privateData))).toString('base64');
    delete publicData.content;
    delete publicData.note;
    delete publicData.fingerprint;
    return { ...publicData, protectedData };
  });
  const tempFile = `${dbFile}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(stored, null, 2), 'utf8');
  fs.renameSync(tempFile, dbFile);
}

function readSettings() {
  try {
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    return { ...settings, shortcut: shortcuts.includes(settings.shortcut) ? settings.shortcut : defaultShortcut, retentionDays: Math.max(1, Math.min(3650, Math.floor(Number(settings.retentionDays) || 7))) };
  } catch { return { retentionDays: 7, protectedKey: null, shortcut: defaultShortcut }; }
}

function writeSettings(settings) {
  const tempFile = `${settingsFile}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(settings, null, 2), 'utf8');
  fs.renameSync(tempFile, settingsFile);
}

function encryptBytes(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', protectionKey, iv);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

function decryptBytes(encrypted) {
  if (!protectionKey) throw new Error('Windows账户的加密密钥当前不可用');
  const iv = encrypted.subarray(0, 12);
  const tag = encrypted.subarray(12, 28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', protectionKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]);
}

function ensureProtectionKey() {
  if (protectionKey) return;
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Windows安全存储当前不可用，暂时无法加密记录');
  }
  const settings = readSettings();
  if (settings.protectedKey) {
    protectionKey = Buffer.from(safeStorage.decryptString(Buffer.from(settings.protectedKey, 'base64')), 'base64');
    return;
  }
  const key = crypto.randomBytes(32);
  const wrappedKey = safeStorage.encryptString(key.toString('base64'));
  settings.protectedKey = wrappedKey.toString('base64');
  writeSettings(settings);
  protectionKey = key;
}

function readImageBuffer(item) {
  const imagePath = path.join(imageDir, item.file);
  const bytes = fs.readFileSync(imagePath);
  return item.protected ? decryptBytes(bytes) : bytes;
}

function toClientItems(items) {
  return items.map(item => {
    if (item.type !== 'image' || !item.file) return item;
    try {
      return { ...item, imageDataUrl: `data:image/png;base64,${readImageBuffer(item).toString('base64')}` };
    } catch {
      return item;
    }
  });
}

function toggleItemProtection(id) {
  const items = readItems();
  const item = items.find(entry => entry.id === id);
  if (!item) throw new Error('找不到这条记录');
  const previousFile = item.file;
  const wasProtected = Boolean(item.protected);
  if (!wasProtected) ensureProtectionKey();
  if (item.type === 'image' && item.file) {
    const imageBytes = readImageBuffer(item);
    item.file = wasProtected ? `${item.id}.png` : `${item.id}.enc`;
    const output = wasProtected ? imageBytes : encryptBytes(imageBytes);
    const tempFile = path.join(imageDir, `${item.file}.tmp`);
    fs.writeFileSync(tempFile, output);
    fs.renameSync(tempFile, path.join(imageDir, item.file));
  }
  item.protected = !wasProtected;
  writeItems(items);
  if (previousFile && previousFile !== item.file) {
    try { fs.unlinkSync(path.join(imageDir, previousFile)); } catch {}
  }
  return toClientItems(items);
}

function imageFingerprint(png) {
  return `image:sha256:${crypto.createHash('sha256').update(png).digest('hex')}`;
}

function matchesImage(item, fingerprint, legacyPrefix) {
  if (item.type !== 'image') return false;
  if (item.fingerprint === fingerprint && item.file && fs.existsSync(path.join(imageDir, item.file))) return true;
  if (!item.file || item.fingerprint !== legacyPrefix) return false;
  try {
    return imageFingerprint(readImageBuffer(item)) === fingerprint;
  } catch {
    return false;
  }
}

function removeImage(file) {
  if (!file) return;
  try { fs.unlinkSync(path.join(imageDir, file)); }
  catch (error) { if (error.code !== 'ENOENT') console.error('Unable to remove obsolete clipboard image', error.code); }
}

function commitHistory(keep, removed) {
  writeItems(keep);
  const retainedFiles = new Set(keep.map(item => item.file));
  for (const { file } of removed) {
    if (!retainedFiles.has(file)) removeImage(file);
  }
  return keep;
}

function captureClipboard() {
  const text = clipboard.readText();
  const image = clipboard.readImage();
  const png = image.isEmpty() ? null : image.toPNG();
  if (!png && !text) {
    lastFingerprint = '';
    return;
  }
  const fingerprint = png ? imageFingerprint(png) : `text:${text}`;
  if (fingerprint === lastFingerprint) return;

  const items = readItems();
  const legacyPrefix = png ? `image:${png.subarray(0, 90).toString('base64')}` : null;
  if (items.some(item => png ? matchesImage(item, fingerprint, legacyPrefix) : item.fingerprint === fingerprint)) {
    lastFingerprint = fingerprint;
    return;
  }

  const item = {
    id: crypto.randomUUID(), type: png ? 'image' : 'text',
    createdAt: new Date().toISOString(), fingerprint, permanent: false, note: '', masked: false
  };
  if (png) {
    item.file = `${item.id}.png`;
    fs.writeFileSync(path.join(imageDir, item.file), png, { flag: 'wx' });
  } else {
    item.content = text;
  }

  const keep = [item];
  const removed = [];
  let regularCount = 1;
  for (const previous of items) {
    if (previous.permanent || regularCount < 500) {
      keep.push(previous);
      if (!previous.permanent) regularCount++;
    } else {
      removed.push(previous);
    }
  }
  try {
    commitHistory(keep, removed);
  } catch (error) {
    removeImage(item.file);
    throw error;
  }
  lastFingerprint = fingerprint;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('history-updated');
}

function cleanupExpired(days) {
  const cutoff = Date.now() - days * 86400000;
  const keep = [];
  const removed = [];
  for (const item of readItems()) {
    const destination = item.permanent || new Date(item.createdAt).getTime() >= cutoff ? keep : removed;
    destination.push(item);
  }
  return removed.length ? commitHistory(keep, removed) : keep;
}

function showWindow(focusSearch = false) {
  if (focusSearch && !mainWindow.isFocused() && windowsFocus) {
    previousForeground = windowsFocus.getForeground();
  } else if (!focusSearch) {
    previousForeground = null;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (!focusSearch) return;
  const send = () => mainWindow.webContents.send('focus-search');
  if (mainWindow.webContents.isLoadingMainFrame()) mainWindow.webContents.once('did-finish-load', send);
  else send();
}

function hideWindow() {
  if (previousForeground && mainWindow.isFocused() && windowsFocus.isWindow(previousForeground)) {
    windowsFocus.setForeground(previousForeground);
  }
  previousForeground = null;
  mainWindow.hide();
}

function setShortcut(choice) {
  if (choice === activeShortcut) return true;
  if (choice !== 'off' && !globalShortcut.register(choice, () => showWindow(true))) return false;
  if (activeShortcut) globalShortcut.unregister(activeShortcut);
  activeShortcut = choice === 'off' ? null : choice;
  return true;
}

function refreshTray() {
  const label = shortcut => shortcut.replace('Control', 'Ctrl');
  const preferred = readSettings().shortcut;
  tray.setToolTip(shortcutUnavailable
    ? `BlueClip · ${label(preferred)} 已被占用`
    : `BlueClip 剪贴板历史${activeShortcut ? ' · ' + label(activeShortcut) : ''}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 BlueClip', click: () => showWindow() },
    {
      label: shortcutUnavailable ? `全局快捷键（${label(preferred)} 已被占用）` : '全局快捷键',
      submenu: shortcuts.map(choice => ({
        label: choice === 'off' ? '关闭快捷键' : label(choice),
        type: 'checkbox',
        checked: choice === (activeShortcut || (preferred === 'off' ? 'off' : null)),
        click: () => {
          const previous = activeShortcut || 'off';
          if (!setShortcut(choice)) {
            dialog.showMessageBox({ type: 'warning', title: 'BlueClip', message: `${label(choice)} 已被其他应用占用。` });
          } else {
            try {
              writeSettings({ ...readSettings(), shortcut: choice });
              shortcutUnavailable = false;
            } catch {
              setShortcut(previous);
              dialog.showMessageBox({ type: 'warning', title: 'BlueClip', message: '无法保存快捷键设置。' });
            }
          }
          refreshTray();
        }
      }))
    },
    {
      label: '开机启动',
      type: 'checkbox',
      enabled: Boolean(loginExecutable),
      checked: Boolean(loginExecutable && startupEnabled(app, loginExecutable)),
      click: (item) => {
        try {
          const before = startupEnabled(app, loginExecutable);
          setStartup(app, loginExecutable, item.checked);
          try { writeSettings({ ...readSettings(), openAtLogin: item.checked }); }
          catch (error) { setStartup(app, loginExecutable, before); throw error; }
        } catch {
          void dialog.showMessageBox({ type: 'warning', title: 'BlueClip', message: '无法更新开机启动设置。' });
        }
        refreshTray();
      }
    },
    {
      label: '永久记录备份',
      submenu: [
        { label: '导出永久记录…', click: () => runBackupAction(exportPermanent) },
        { label: '从备份恢复…', click: () => runBackupAction(restorePermanent) }
      ]
    },
    { type: 'separator' },
    { label: '退出', click: () => { app.isQuitting = true; app.quit(); } }
  ]));
}

const backupFilters = [{ name: 'BlueClip 备份', extensions: ['blueclip-backup'] }];

async function runBackupAction(action) {
  if (backupBusy) return;
  backupBusy = true;
  try {
    showWindow();
    await action();
  } catch (error) {
    await dialog.showMessageBox(mainWindow, {
      type: 'error', title: 'BlueClip', message: '备份操作未完成。',
      detail: error.code ? '请检查备份文件、图片文件和目标目录的访问权限。' : error.message
    });
  } finally {
    backupBusy = false;
  }
}

async function exportPermanent() {
  const records = readItems();
  if (!records.some(item => item.permanent)) {
    await dialog.showMessageBox(mainWindow, { title: 'BlueClip', message: '没有可导出的永久记录。' });
    return;
  }
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: '导出永久记录（包含原文、原图和备注）',
    defaultPath: `BlueClip-${new Date().toISOString().slice(0, 10)}.blueclip-backup`,
    filters: backupFilters
  });
  if (canceled || !filePath) return;
  const destination = /\.blueclip-backup$/i.test(filePath) ? filePath : `${filePath}.blueclip-backup`;
  saveBackup(destination, createBackup(records, readImageBuffer));
  await dialog.showMessageBox(mainWindow, {
    title: 'BlueClip', message: `已导出 ${records.filter(item => item.permanent).length} 条永久记录。`
  });
}

function mergePermanent(records) {
  const items = readItems();
  const known = new Set();
  for (const item of items) {
    if (!item.permanent) continue;
    if (item.type === 'text') known.add(backupKey(item));
    else {
      try { known.add(backupKey(item, imageFingerprint(readImageBuffer(item)))); }
      catch { /* A missing local image must not prevent recovering it from backup. */ }
    }
  }
  const added = [];
  const files = [];
  try {
    for (const { item, png } of records) {
      const fingerprint = png ? imageFingerprint(png) : `text:${item.content}`;
      const key = backupKey(item, fingerprint);
      if (known.has(key)) continue;
      known.add(key);
      const id = crypto.randomUUID();
      const entry = { ...item, id, fingerprint };
      if (png) {
        entry.file = `${id}.png`;
        fs.writeFileSync(path.join(imageDir, entry.file), png, { flag: 'wx' });
        files.push(entry.file);
      }
      added.push(entry);
    }
    if (added.length) writeItems([...items, ...added].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)));
  } catch (error) {
    for (const file of files) removeImage(file);
    throw error;
  }
  return added.length;
}

async function restorePermanent() {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: '从备份恢复永久记录（合并到现有记录）', filters: backupFilters, properties: ['openFile']
  });
  if (canceled || !filePaths[0]) return;
  const records = parseBackup(fs.readFileSync(filePaths[0], 'utf8'), png => !nativeImage.createFromBuffer(png).isEmpty());
  const imported = mergePermanent(records);
  if (imported) mainWindow.webContents.send('history-updated');
  await dialog.showMessageBox(mainWindow, {
    title: 'BlueClip', message: `已恢复 ${imported} 条永久记录，跳过 ${records.length - imported} 条相同记录。`
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    show: !process.argv.includes('--hidden'),
    width: 1040,
    height: 720,
    minWidth: 780,
    minHeight: 560,
    backgroundColor: '#f5f9ff',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
    title: 'BlueClip',
    icon: path.join(__dirname, 'icon.png')
  });
  mainWindow.loadFile('index.html');
  mainWindow.on('close', (event) => {
    if (!app.isQuitting) { event.preventDefault(); hideWindow(); }
  });
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'icon.png')));
  shortcutUnavailable = !setShortcut(readSettings().shortcut);
  refreshTray();
  tray.on('double-click', () => showWindow());
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (argv.includes('--hidden')) return;
    if (mainWindow && !mainWindow.isDestroyed()) showWindow(true);
  });
  app.whenReady().then(startApp);
}

function startApp() {
  if (process.platform === 'win32') {
    const user32 = require('koffi').load('user32.dll');
    windowsFocus = {
      getForeground: user32.func('uintptr_t __stdcall GetForegroundWindow()'),
      isWindow: user32.func('int __stdcall IsWindow(uintptr_t hwnd)'),
      setForeground: user32.func('int __stdcall SetForegroundWindow(uintptr_t hwnd)')
    };
  }
  ensureStorage();
  loginExecutable = startupPath();
  if (loginExecutable) {
    try { migrateStartup(app, loginExecutable, readSettings().openAtLogin !== false); }
    catch (error) { console.error('Unable to initialize BlueClip startup', error.code || error.name); }
  }
  createWindow();
  createTray();
  cleanupExpired(readSettings().retentionDays);
  pollTimer = setInterval(() => {
    try { captureClipboard(); }
    catch (error) { console.error('Could not save clipboard history', error.code || error.name); }
  }, 700);
  cleanupTimer = setInterval(() => cleanupExpired(readSettings().retentionDays), 60 * 60 * 1000);
  ipcMain.handle('get-history', () => toClientItems(readItems()).map(item => item.file ? { ...item, filePath: pathToFileURL(path.join(imageDir, item.file)).href } : item));
  ipcMain.handle('get-settings', () => readSettings());
  ipcMain.handle('set-retention', (_, days) => {
    const retentionDays = Number(days);
    if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) throw new Error('保留天数需为 1 到 3650 的整数');
    writeSettings({ ...readSettings(), retentionDays });
    const items = toClientItems(cleanupExpired(retentionDays)).map(item => item.file ? { ...item, filePath: pathToFileURL(path.join(imageDir, item.file)).href } : item);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('history-updated');
    return { retentionDays, items };
  });
  ipcMain.handle('cleanup', (_, days) => toClientItems(cleanupExpired(days)).map(item => item.file ? { ...item, filePath: pathToFileURL(path.join(imageDir, item.file)).href } : item));
  ipcMain.handle('hide-window', event => {
    if (event.sender === mainWindow.webContents) hideWindow();
  });
  ipcMain.handle('copy-item', (_, { id }) => {
    const item = readItems().find(entry => entry.id === id);
    if (!item) throw new Error('找不到这条记录');
    if (item.type === 'text') clipboard.writeText(item.content || '');
    else clipboard.writeImage(nativeImage.createFromBuffer(readImageBuffer(item)));
  });
  ipcMain.handle('delete-item', (_, id) => {
    const items = readItems();
    const target = items.find(item => item.id === id);
    const keep = target ? commitHistory(items.filter(item => item.id !== id), [target]) : items;
    return toClientItems(keep);
  });
  ipcMain.handle('update-item', (_, { id, permanent, note, masked }) => {
    const items = readItems();
    const target = items.find(x => x.id === id);
    if (!target) return items;
    if (typeof permanent === 'boolean') target.permanent = permanent;
    if (typeof note === 'string') target.note = note.trim();
    if (typeof masked === 'boolean') target.masked = masked;
    writeItems(items);
    return toClientItems(items).map(item => item.file ? { ...item, filePath: pathToFileURL(path.join(imageDir, item.file)).href } : item);
  });
  ipcMain.handle('clear-history', () => {
    const items = readItems();
    return toClientItems(commitHistory(items.filter(item => item.permanent), items.filter(item => !item.permanent)));
  });
  ipcMain.handle('toggle-protection', (_, id) => toClientItems(toggleItemProtection(id)).map(item => item.file ? { ...item, filePath: pathToFileURL(path.join(imageDir, item.file)).href } : item));
}

app.on('before-quit', () => {
  app.isQuitting = true;
  if (app.isReady()) globalShortcut.unregisterAll();
  clearInterval(pollTimer);
  clearInterval(cleanupTimer);
});
app.on('window-all-closed', (event) => event.preventDefault());
