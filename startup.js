const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const name = 'com.blueclip.app';
const legacyName = 'electron.app.Electron';
const runKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const args = ['--hidden'];

function runValue(valueName) {
  try {
    const output = execFileSync('reg.exe', ['query', runKey, '/v', valueName], { windowsHide: true, encoding: 'buffer', stdio: ['ignore', 'pipe', 'ignore'] });
    const text = output.toString('latin1');
    return text.match(/REG_(?:EXPAND_)?SZ\s+(.+)\s*$/m)?.[1].trim();
  } catch {
    return undefined;
  }
}

function startupPath() {
  const executable = process.env.PORTABLE_EXECUTABLE_FILE;
  return process.platform === 'win32' && executable && path.isAbsolute(executable) && fs.existsSync(executable)
    ? executable : undefined;
}

function setStartup(app, executable, enabled) {
  app.setLoginItemSettings({ name, path: executable, args, openAtLogin: enabled });
}

function startupEnabled(app, executable) {
  const status = app.getLoginItemSettings({ path: `"${executable}"`, args });
  return status.launchItems?.find(item => item.name === name && item.scope === 'user')?.enabled ?? status.openAtLogin;
}

function migrateStartup(app, executable, enabled) {
  const legacyCommand = runValue(legacyName);
  const legacyPath = legacyCommand?.match(/^"?(.+\\BlueClip(?:-Layout-Fix)?\.exe)"?\s+--hidden$/i)?.[1];
  const relative = legacyPath && path.relative(os.tmpdir(), legacyPath);
  const ownLegacy = relative && !path.isAbsolute(relative) && !relative.startsWith('..');
  const current = runValue(name);
  // The registry output is encoded in the system code page, so use Electron's
  // Unicode-aware query to compare existing launch paths.
  const existing = app.getLoginItemSettings({ path: `"${executable}"`, args });
  if (enabled && (!current || !existing.launchItems?.some(item => item.name === name && item.scope === 'user'))) {
    setStartup(app, executable, true);
  }
  if (ownLegacy) app.setLoginItemSettings({ name: legacyName, openAtLogin: false });
}

module.exports = { startupPath, setStartup, startupEnabled, migrateStartup };
