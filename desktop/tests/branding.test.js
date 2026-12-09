const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const desktopDir = path.resolve(__dirname, '..');
const indexHtmlPath = path.join(desktopDir, 'src', 'index.html');
const mainProcessPath = path.join(desktopDir, 'main.js');
const packageJsonPath = path.join(desktopDir, 'package.json');
const windowsIconPath = path.join(desktopDir, 'src', 'assets', 'icon.ico');
const desktopIconPngPath = path.join(desktopDir, 'src', 'assets', 'icon.png');
const afterPackScriptPath = path.join(desktopDir, 'scripts', 'after-pack.js');

function parseIcoEntries(buffer) {
  assert.equal(buffer.readUInt16LE(0), 0, 'ICO reserved header must be 0');
  assert.equal(buffer.readUInt16LE(2), 1, 'File must be an ICO image');

  const count = buffer.readUInt16LE(4);
  const entries = [];

  for (let index = 0; index < count; index += 1) {
    const offset = 6 + (index * 16);
    entries.push({
      width: buffer[offset] || 256,
      height: buffer[offset + 1] || 256,
      bitCount: buffer.readUInt16LE(offset + 6),
      bytesInRes: buffer.readUInt32LE(offset + 8),
      imageOffset: buffer.readUInt32LE(offset + 12)
    });
  }

  return entries;
}

function readPngSize(filePath) {
  const buffer = fs.readFileSync(filePath);

  assert.equal(buffer.toString('ascii', 12, 16), 'IHDR', `${path.basename(filePath)} must be a PNG`);
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

test('desktop shell uses Juice Journal branding in the title bar', () => {
  const html = fs.readFileSync(indexHtmlPath, 'utf8');

  assert.match(html, /<title>\s*Juice Journal\s*<\/title>/i);
  assert.match(html, /<h1 lang="en">\s*Juice Journal\s*<\/h1>/i);
  assert.doesNotMatch(html, /PoE\s*<span>\s*Farm\s*<\/span>/i);
  assert.doesNotMatch(html, />\s*POE FARM\s*</i);
});

test('desktop shell reuses the packaged app icon in visible brand surfaces', () => {
  const html = fs.readFileSync(indexHtmlPath, 'utf8');

  assert.ok(fs.existsSync(desktopIconPngPath), 'Expected desktop icon.png to exist');
  assert.match(html, /<img[^>]+src="assets\/icon\.png"[^>]+class="brand-logo-image"/i);
});

test('desktop package and main process point to the branded window metadata', () => {
  const mainProcess = fs.readFileSync(mainProcessPath, 'utf8');
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));

  assert.equal(packageJson.build.productName, 'Juice Journal');
  assert.equal(packageJson.build.win.icon, 'src/assets/icon.ico');
  assert.equal(packageJson.build.win.signAndEditExecutable, false);
  assert.equal(packageJson.build.afterPack, 'scripts/after-pack.js');

  assert.match(mainProcess, /const APP_NAME = 'Juice Journal';/);
  assert.match(mainProcess, /app\.setAppUserModelId\(app\.isPackaged \? APP_ID : DEV_APP_ID\);/);
  assert.match(mainProcess, /app\.setName\(APP_NAME\);/);
  assert.match(mainProcess, /applyWindowsAppIdentity\(\);/);
  assert.match(mainProcess, /icon:\s*createWindowIcon\(\),/);
  assert.match(mainProcess, /title:\s*APP_NAME/);
});

test('only the installed app takes the Windows app id; a dev or test run takes its own', () => {
  const mainProcess = fs.readFileSync(mainProcessPath, 'utf8');
  const constants = ['APP_NAME', 'APP_ID', 'DEV_APP_ID'].map((name) => mainProcess.match(new RegExp(`const ${name} = [^\\n]*`))[0]);
  const start = mainProcess.indexOf('function applyWindowsAppIdentity()');
  const end = start + mainProcess.slice(start).search(/\r?\n\}\r?\n/) + 3;

  const idFor = (isPackaged) => {
    const calls = [];
    const context = vm.createContext({
      process: { platform: 'win32' },
      app: { isPackaged, setAppUserModelId: (id) => calls.push(id), setName() {} }
    });
    vm.runInContext(`${constants.join('\n')}\n${mainProcess.slice(start, end)}\napplyWindowsAppIdentity();`, context);
    return calls;
  };

  assert.deepEqual(idFor(true), ['JuiceJournal.Desktop']);
  assert.deepEqual(idFor(false), ['JuiceJournal.Desktop.Dev']);
});

test('desktop main process loads the taskbar window icon as a native image', () => {
  const mainProcess = fs.readFileSync(mainProcessPath, 'utf8');

  assert.match(mainProcess, /function\s+createWindowIcon\(\)/);
  assert.match(mainProcess, /nativeImage\.createFromPath\(APP_ICON_PATH\)/);
  assert.match(mainProcess, /mainWindow\.setIcon\(createWindowIcon\(\)\)/);
  assert.match(mainProcess, /icon:\s*createWindowIcon\(\),/);
});

test('desktop applies the Windows app identity before Electron is ready', () => {
  const mainProcess = fs.readFileSync(mainProcessPath, 'utf8');
  const identityCallIndex = mainProcess.indexOf('applyWindowsAppIdentity();');
  const readyCallIndex = mainProcess.indexOf('app.whenReady().then');

  assert.ok(identityCallIndex >= 0, 'Expected main process to apply Windows app identity');
  assert.ok(readyCallIndex >= 0, 'Expected main process to register app.whenReady');
  assert.ok(
    identityCallIndex < readyCallIndex,
    'Expected AppUserModelID to be applied before app.whenReady handlers create windows'
  );
});

test('development mode does not open DevTools unless explicitly requested', () => {
  const mainProcess = fs.readFileSync(mainProcessPath, 'utf8');

  assert.match(mainProcess, /JUICE_JOURNAL_OPEN_DEVTOOLS/);
  assert.match(mainProcess, /process\.argv\.includes\(['"]--devtools['"]\)/);
  assert.doesNotMatch(
    mainProcess,
    /if\s*\(\s*isDev\s*\)\s*\{\s*mainWindow\.webContents\.openDevTools\(\)/s
  );
});

test('desktop build defines an afterPack hook that patches the packaged exe icon', () => {
  const script = fs.readFileSync(afterPackScriptPath, 'utf8');

  assert.match(script, /rcedit/);
  assert.match(script, /appOutDir/);
  assert.match(script, /icon\.ico/);
  assert.match(script, /productFilename/);
  assert.match(script, /\.exe/);
  // Task Manager lists a process by its FileDescription.
  assert.match(script, /FileDescription:\s*'Juice Journal'/);
});

test('the packaged exe names the package author as its company, not the Electron default', () => {
  const { versionStrings } = require(afterPackScriptPath);
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
  const strings = versionStrings({ productFilename: 'Juice Journal', companyName: packageJson.author.name, year: 2026 });

  assert.equal(strings.CompanyName, 'JuiceJournal Team');
  assert.equal(strings.LegalCopyright, 'Copyright (C) 2026 JuiceJournal Team');
  assert.equal(strings.FileDescription, 'Juice Journal');
  assert.equal(strings.OriginalFilename, 'Juice Journal.exe');

  const script = fs.readFileSync(afterPackScriptPath, 'utf8');
  assert.match(script, /companyName: context\.packager\?\.appInfo\?\.companyName/);
  assert.match(script, /'version-string': versionStrings\(/);
});

test('desktop package exposes a packaged dev runner for taskbar icon validation', () => {
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));

  assert.equal(
    packageJson.scripts['dev:packaged'],
    'powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start-packaged-dev.ps1 -Build'
  );
});

test('desktop development script runs plain Electron', () => {
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));

  assert.equal(packageJson.scripts.dev, 'electron . --dev');
  // Windows shows the author as the publisher under Installed apps.
  assert.equal(packageJson.author?.name, 'JuiceJournal Team');
  assert.equal(fs.existsSync(path.join(desktopDir, 'scripts', 'start-dev.js')), false);
});

test('desktop build includes the overlay preload script', () => {
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));

  assert.ok(
    packageJson.build.files.includes('overlay-preload.js'),
    'Expected packaged builds to include overlay-preload.js'
  );
});

test('desktop window opens large enough to avoid default dashboard scrolling', () => {
  const mainProcess = fs.readFileSync(mainProcessPath, 'utf8');

  assert.match(mainProcess, /width:\s*1440,/);
  assert.match(mainProcess, /height:\s*960,/);
  assert.match(mainProcess, /minWidth:\s*1180,/);
  assert.match(mainProcess, /minHeight:\s*820,/);
});

test('windows icon includes taskbar-friendly sizes', () => {
  const iconBuffer = fs.readFileSync(windowsIconPath);
  const entries = parseIcoEntries(iconBuffer);
  const sizes = new Set(entries.map((entry) => entry.width));

  for (const requiredSize of [16, 32, 48, 64, 128, 256]) {
    assert.ok(
      sizes.has(requiredSize),
      `Expected icon.ico to include a ${requiredSize}x${requiredSize} entry`
    );
  }
});

test('brand icons are generated from the vector mark sources', () => {
  const assetsDir = path.join(desktopDir, 'src', 'assets');
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));

  assert.ok(fs.existsSync(path.join(assetsDir, 'brand', 'mark.svg')), 'Expected brand/mark.svg');
  assert.ok(fs.existsSync(path.join(assetsDir, 'brand', 'mark-small.svg')), 'Expected brand/mark-small.svg');
  assert.equal(packageJson.scripts['icon:build'], 'electron scripts/build-brand-assets.js');
  assert.deepEqual(readPngSize(desktopIconPngPath), { width: 1024, height: 1024 });
});

test('tray icon ships a pixel-sized image for each common Windows display scale', () => {
  const assetsDir = path.join(desktopDir, 'src', 'assets');

  for (const [fileName, size] of [
    ['tray-icon.png', 16],
    ['tray-icon@1.25x.png', 20],
    ['tray-icon@1.5x.png', 24],
    ['tray-icon@2x.png', 32]
  ]) {
    assert.deepEqual(readPngSize(path.join(assetsDir, fileName)), { width: size, height: size }, fileName);
  }
});
