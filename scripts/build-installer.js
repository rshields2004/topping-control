#!/usr/bin/env node
// Builds release/Topping-Control-Setup-<version>.exe on Windows, macOS or Linux.
// Needs Node.js and NSIS (makensis):
//   Windows: winget install NSIS.NSIS   (or https://nsis.sourceforge.io)
//   Linux:   sudo apt install nsis
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const { version } = require(path.join(root, 'package.json'));
const unpacked = path.join(root, 'release', 'win-unpacked');
const outFile = path.join(root, 'release', `Topping-Control-Setup-${version}.exe`);
const isWin = process.platform === 'win32';

function run(cmd, args, { shell = false } = {}) {
  console.log(`> ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell });
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(r.status || 1);
}

function findMakensis() {
  const candidates = ['makensis'];
  if (isWin) {
    for (const base of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]) {
      if (base) candidates.push(path.join(base, 'NSIS', 'makensis.exe'));
    }
  }
  for (const c of candidates) {
    const r = spawnSync(c, ['-VERSION'], { stdio: 'ignore' });
    if (!r.error && r.status === 0) return c;
  }
  console.error('\nCould not find makensis. Install NSIS first:');
  console.error(isWin ? '  winget install NSIS.NSIS' : '  sudo apt install nsis');
  process.exit(1);
}

const makensis = findMakensis();

// 1. Package the Electron app for Windows x64 as an unpacked folder (no signing, no Wine needed).
//    npx is a .cmd file on Windows, so it has to go through the shell there.
run('npx', ['electron-builder', '--win', 'dir', '--x64'], { shell: isWin });
fs.rmSync(path.join(unpacked, 'resources', 'app-update.yml'), { force: true });

// 1b. Put our icon and version details on the .exe (pure JavaScript, no Wine needed).
run(process.execPath, [
  path.join(root, 'scripts', 'set-exe-resources.js'),
  path.join(unpacked, 'Topping Control.exe'),
  path.join(root, 'assets', 'icon.ico'),
  version,
]);

// 2. Wrap it in a per-user NSIS installer.
run(makensis, [
  '-V2',
  `-DVERSION=${version}`,
  `-DSRCDIR=${unpacked}`,
  `-DOUTFILE=${outFile}`,
  `-DICON=${path.join(root, 'assets', 'icon.ico')}`,
  path.join(root, 'installer', 'installer.nsi'),
]);

console.log(`\nBuilt ${path.relative(root, outFile)}`);
