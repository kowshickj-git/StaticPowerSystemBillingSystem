// Uses the Setup window the way a person does: SETUP_DIR=<unpacked Setup ZIP> node tests/setup.e2e.mjs
// Everything goes into temporary folders and a registry key of its own, and Windows' installer is
// replaced, so nothing is set up on this computer. scripts/try-setup.ps1 does it for real, on GitHub's machine.
// SHOTS=<folder> saves pictures of the pages, and OFFSCREEN=1 keeps the windows out of sight.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const zip = path.resolve(process.env.SETUP_DIR ?? '');
const manifest = JSON.parse(fs.readFileSync(path.join(zip, 'setup', 'files.json'), 'utf8'));
const { version } = manifest;
const NAME = 'Static Power System Billing Software';
// Windows may give this folder in its short form (RUNNER~1). Setup has to see that it is the same one.
const given = fs.mkdtempSync(path.join(os.tmpdir(), 'sps-setup-app-'));
const base = fs.realpathSync.native(given);
const place = path.join(base, 'Person ä');
const local = path.join(place, 'Programs', `${NAME} local version`);
const desktop = path.join(place, 'Desktop', `${NAME}.lnk`);
const books = path.join(place, NAME);
const KEY = 'HKCU\\Software\\SPS Setup Test';
const runtime = (dir) => path.join(dir, 'node_modules', 'electron', 'dist', 'electron.exe');
const problems = [];
let app;
let page;

fs.mkdirSync(path.join(books, 'companies'), { recursive: true });
fs.writeFileSync(path.join(books, 'companies', 'books.sqlite'), 'This stands for the books.');
const booksKept = () => assert.equal(fs.readFileSync(path.join(books, 'companies', 'books.sqlite'), 'utf8'), 'This stands for the books.');

/** Keeps the window off the screen while a person is working. */
function offscreen(main) {
  const dir = fs.mkdtempSync(path.join(base, 'boot-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'boot', version, main: 'boot.cjs' }));
  fs.writeFileSync(path.join(dir, 'boot.cjs'), `const { BrowserWindow } = require('electron');
BrowserWindow.prototype.show = function () { this.setPosition(-5000, 0); this.showInactive(); };
BrowserWindow.prototype.focus = function () {};
require(${JSON.stringify(main)});`);
  return dir;
}

/** Runs something inside the program. Playwright sometimes loses the answer, so it asks again: all of these may run twice. */
async function inside(fn, arg) {
  for (let i = 1; ; i++) {
    try {
      return await app.evaluate(fn, arg);
    } catch (e) {
      if (i === 4 || !/garbage collected/.test(String(e))) throw e;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

/** Windows as this step needs it. The rest of the registry and the file system are real. */
async function open(windows = {}, { from = zip, args = [] } = {}) {
  const env = { ...process.env, SPS_SETUP_DIR: path.join(given, 'Person ä') };
  delete env.ELECTRON_RUN_AS_NODE;
  const home = path.join(from, 'setup');
  const flags = ['--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'];
  const exe = from === zip ? runtime(path.join(zip, 'project')) : runtime(from);
  app = await _electron.launch({ executablePath: exe, args: [process.env.OFFSCREEN ? offscreen(path.join(home, 'main.cjs')) : home, ...args, ...flags], env });
  page = await app.firstWindow();
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  await page.waitForSelector('h2');
  await inside(({ shell }, w) => {
    if (globalThis.w) return;
    Object.assign(globalThis, { w: { sac: 0, msi: 0, program: 0, installed: '', space: 0, ...w }, calls: [], opened: [] });
    shell.openPath = async (p) => { globalThis.opened.push(p); return ''; };
    shell.showItemInFolder = (p) => { globalThis.opened.push(p); };
    const cp = process.getBuiltinModule('node:child_process');
    const fsx = process.getBuiltinModule('node:fs');
    const real = cp.execFile;
    const statfs = fsx.statfsSync;
    fsx.statfsSync = (p) => (globalThis.w.space ? { bavail: globalThis.w.space, bsize: 1 } : statfs(p));
    const GUID = '{11111111-2222-3333-4444-555555555555}';
    const ended = (code) => (code ? Object.assign(new Error(`Command failed with code ${code}`), { code }) : null);
    cp.execFile = (file, a, options, done) => {
      const name = file.split('\\').pop().toLowerCase();
      const x = globalThis.w;
      const line = a.join(' ');
      if (name === 'msiexec.exe') {
        globalThis.calls.push(line);
        if (a[0] === '/x') x.installed = '';
        else if (!x.msi) x.installed = x.next;
        return setTimeout(() => done(ended(a[0] === '/x' ? 0 : x.msi), '', ''), 250);
      }
      if (line.includes('--setup-check') && !line.includes('local version')) { globalThis.calls.push(`check ${file}`); return done(ended(x.program), '', ''); }
      if (name === 'reg.exe' && line.includes('CI\\Policy')) return done(null, `\r\nHKEY_LOCAL_MACHINE\\X\r\n    VerifiedAndReputablePolicyState    REG_DWORD    0x${x.sac}\r\n`, '');
      if (name === 'reg.exe' && a[0] === 'query' && line.includes('CurrentVersion\\Uninstall')) {
        if (!x.installed || line.startsWith('query HKLM')) return done(ended(1), '', '');
        return done(null, `\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${GUID}\r\n    DisplayName    REG_SZ    Static Power System Billing Software\r\n    DisplayVersion    REG_SZ    ${x.installed}\r\n`, '');
      }
      return real(file, a, options, done);
    };
  }, { next: `${version}.0`, ...windows });
  await page.reload();
  await page.waitForSelector('h2');
}
const heading = async (text) => {
  await page.locator('h2', { hasText: text }).waitFor({ timeout: 120_000 });
  // Every page fits in the window, and the suggested button has the keyboard.
  const fit = await page.evaluate(() => {
    const m = document.querySelector('main');
    return { tall: m.scrollHeight <= m.clientHeight + 1, wide: document.documentElement.scrollWidth <= innerWidth, focus: document.activeElement?.tagName };
  });
  assert.deepEqual(fit, { tall: true, wide: true, focus: 'BUTTON' }, text);
};
const says = async (text) => { await page.locator('main', { hasText: text }).waitFor({ timeout: 5_000 }); };
const button = (name) => page.getByRole('button', { name, exact: true });
const shot = async (name) => { if (process.env.SHOTS) { await page.waitForTimeout(250); await page.screenshot({ path: path.join(process.env.SHOTS, `setup-${name}.png`) }); } };
const close = () => app.close();
/** Something that closes the window, perhaps before the key or the button is let go. */
const closes = async (action) => { const gone = app.waitForEvent('close'); await action().catch(() => undefined); await gone; };
const focused = () => page.evaluate(() => document.activeElement.textContent);
const calls = () => inside(() => globalThis.calls);
const opened = () => inside(() => globalThis.opened);
const receipt = () => JSON.parse(fs.readFileSync(path.join(local, 'installed.json'), 'utf8'));
const setVersion = (v) => fs.writeFileSync(path.join(local, 'installed.json'), JSON.stringify({ ...receipt(), version: v }));
const registry = () => { try { return execFileSync('reg.exe', ['query', `${KEY}\\com.staticpowersystems.billing.local`, '/s'], { encoding: 'utf8', stdio: 'pipe' }); } catch { return ''; } };
const links = () => ['Desktop', 'Start Menu'].map((d) => fs.existsSync(path.join(place, d, `${NAME}.lnk`)));

/** Another program that has a file open and does not share it, as the software does with its lock file. */
async function hold(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$f = [IO.File]::Open($env:SPS_HOLD, 'OpenOrCreate', 'ReadWrite', 'None'); 'held'; [Console]::In.ReadLine() | Out-Null; $f.Close(); Remove-Item -LiteralPath $env:SPS_HOLD"], { env: { ...process.env, SPS_HOLD: file }, stdio: ['pipe', 'pipe', 'inherit'] });
  await new Promise((resolve) => child.stdout.on('data', (d) => { if (String(d).includes('held')) resolve(); }));
  return () => new Promise((resolve) => { child.on('exit', resolve); child.stdin.end('\n'); });
}

let passed = 0;
const failed = [];
async function step(name, fn) {
  try {
    await fn();
    if (problems.length) throw new Error(problems.splice(0).join('\n'));
    passed++;
    console.log(`ok   ${name}`);
  } catch (e) {
    failed.push(name);
    console.log(`FAIL ${name}\n     ${String(e.stack ?? e).split('\n').slice(0, 8).join('\n     ')}`);
    if (page && process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `setup-FAIL-${failed.length}.png`) }).catch(() => undefined);
    problems.length = 0;
  }
  await app?.close().catch(() => undefined);
  booksKept();
}

try {
  await step('a normal laptop: the Windows installer is used, and the program is tried before it says ready', async () => {
    await open();
    await heading('Set up on this computer');
    await says('No internet or administrator password is needed.');
    assert.equal(await page.locator('#version').innerText(), `Setup, version ${version}`);
    await shot('01-ready');
    await page.keyboard.press('Enter'); // the suggested button
    await page.getByRole('progressbar').waitFor();
    await heading('It is ready');
    await says('The first time, a Welcome page opens.');
    const list = await calls();
    assert.match(list[0], /^\/i .*\.msi \/qn \/norestart \/l\*v .*installer\.log$/);
    assert.match(list[1], /^check .*\\Programs\\Static Power System Billing Software\\Static Power System Billing Software\.exe$/);
    assert.equal(list.length, 2);
    assert.deepEqual([fs.existsSync(local), links()], [false, [false, false]]);
  });

  await step('a normal laptop: an update, the same version again, and a newer one', async () => {
    await open({ installed: '1.1.0.0' });
    await heading(`Update version 1.1.0 to ${version}`);
    await says('it makes a safety copy of them');
    await shot('02-update');
    await button('Update').click();
    await heading(`Updated to version ${version}`);
    await says('Your books are as they were.');
    await close();
    await open({ installed: `${version}.0` });
    await heading(`Version ${version} is already set up`);
    await shot('03-again');
    await button('Set it up again').click();
    await heading('It is ready');
    await close();
    await open({ installed: '9.0.0.0' });
    await heading('A newer version is already set up');
    await says('This computer has version 9.0.0.');
    await shot('04-newer');
    assert.equal(await button('Set up').count() + await button('Update').count(), 0);
  });

  await step('Windows does not let the installer in: it says so, and offers the local version', async () => {
    await open({ msi: 1625 });
    await button('Set up').click();
    await heading('Windows blocks the normal version here');
    await says('does not allow a new program without a paid signature');
    await shot('05-blocked-installer');
    assert.equal(fs.existsSync(local), false);
  });

  await step('Windows does not let the installed program run: it is taken out again', async () => {
    await open({ program: 1 });
    await button('Set up').click();
    await heading('Windows blocks the normal version here');
    const list = await calls();
    assert.match(list[2], /^\/x \{11111111-2222-3333-4444-555555555555\} \/qn/);
    assert.equal(fs.existsSync(local), false);
  });

  await step('the installer fails: the reason is shown, and it can be tried again', async () => {
    await open({ msi: 1603 });
    await button('Set up').click();
    await heading('It could not be set up');
    await says('The Windows Installer stopped with code 1603.');
    await says('Your books were not touched.');
    await shot('06-failed');
    await button('Show the details file').click();
    assert.match((await opened())[0], /setup\.log$/);
    await button('Try again').click();
    await heading('Set up on this computer');
    await inside(() => { globalThis.w.msi = 1618; });
    await button('Set up').click();
    await says('Windows is installing something else at the moment.');
  });

  await step('Smart App Control: nothing happens without a yes', async () => {
    await open({ sac: 1 });
    await heading('Windows blocks the normal version here');
    await says('Smart App Control is on.');
    await says('Windows allows it because it recognises Electron, not because it has checked this software.');
    await says('Nothing is switched off or changed in Windows.');
    await shot('07-blocked');
    assert.equal(await focused(), 'Cancel');
    await closes(() => page.keyboard.press('Enter')); // an accidental Enter changes nothing
    assert.deepEqual([fs.existsSync(local), links(), registry()], [false, [false, false], '']);
  });

  await step('Smart App Control: with a yes, the local version is set up', async () => {
    await open({ sac: 1 });
    await button('Set up the local version').click();
    await heading('It is ready');
    await says('is on your desktop and in the Start menu.');
    await shot('08-ready');
    assert.deepEqual(await calls(), [], 'the installer was not used');
    const { files, version: v } = receipt();
    assert.equal(v, version);
    for (const f of files) assert.ok(fs.existsSync(path.join(local, f)), f);
    assert.equal(files.length, manifest.files.filter((f) => f.to).length);
    assert.equal(fs.readFileSync(path.join(local, 'package.json'), 'utf8'), fs.readFileSync(path.join(zip, 'project', 'package.json'), 'utf8'));
    assert.deepEqual(links(), [true, true]);
    const link = await inside(({ shell }, f) => shell.readShortcutLink(f), desktop);
    assert.deepEqual([link.target, link.args, link.cwd, link.icon, link.appUserModelId], [runtime(local), `"${local}"`, local, path.join(local, 'icon.ico'), 'com.staticpowersystems.billing']);
    const list = registry();
    assert.match(list, new RegExp(`DisplayVersion\\s+REG_SZ\\s+${version.replaceAll('.', '\\.')}`));
    assert.match(list, /UninstallString\s+REG_SZ\s+".*electron\.exe" ".*local version\\setup" --remove/);
    await closes(() => button('Open it').click());
  });

  await step('the local version: it opens, again and as an update, and keeps a person\'s own files', async () => {
    const own = path.join(local, 'dist', 'my notes.txt');
    fs.writeFileSync(own, 'mine');
    await open({ sac: 1 });
    await heading(`Version ${version} is already set up`);
    await inside(({ shell }) => { shell.openPath = async (p) => { globalThis.opened.push(p); return 'Windows cannot find it.'; }; });
    await button('Open it').click();
    await says('Use its icon on the desktop. (Windows cannot find it.)');
    assert.deepEqual(await opened(), [desktop]);
    await close();

    fs.writeFileSync(path.join(local, 'dist', 'main', 'index.cjs'), 'damaged');
    await open({ sac: 1 });
    await button('Set it up again').click();
    await heading('It is ready');
    assert.notEqual(fs.readFileSync(path.join(local, 'dist', 'main', 'index.cjs'), 'utf8'), 'damaged');
    await close();

    setVersion('1.1.0');
    await open({ sac: 1 });
    await heading(`Update version 1.1.0 to ${version}`);
    await button('Update').click();
    await heading(`Updated to version ${version}`);
    assert.deepEqual([receipt().version, fs.readFileSync(own, 'utf8')], [version, 'mine']);
    assert.deepEqual(fs.readdirSync(path.dirname(local)), [path.basename(local)], 'nothing is left next to it');
    await close();

    setVersion('9.0.0');
    await open({ sac: 1 });
    await heading('A newer version is already set up');
    setVersion(version);
  });

  await step('the software is open: Setup waits until it is closed', async () => {
    const release = await hold(path.join(books, 'lockfile'));
    await open({ sac: 1 });
    await button('Set it up again').click();
    await heading('The software is open');
    await shot('09-open');
    await button('Try again').click();
    await heading('The software is open');
    await release();
    await button('Try again').click();
    await heading('It is ready');
  });

  await step('a program file is in use: the earlier version stays as it was', async () => {
    const before = fs.statSync(path.join(local, 'dist', 'main', 'app.cjs')).mtimeMs;
    const file = path.join(local, 'dist', 'in use.txt');
    const release = await hold(file);
    await open({ sac: 1 });
    await button('Set it up again').click();
    await heading('It could not be set up');
    await says('The earlier version is in use');
    assert.equal(fs.statSync(path.join(local, 'dist', 'main', 'app.cjs')).mtimeMs, before);
    assert.deepEqual(fs.readdirSync(path.dirname(local)), [path.basename(local)]);
    await release();
  });

  await step('a ZIP that was not unpacked completely, or is damaged', async () => {
    const file = path.join(zip, 'project', 'dist', 'icon.png');
    fs.renameSync(file, `${file}.away`);
    try {
      await open({ sac: 1 });
      await heading('Some files are missing or damaged');
      await says('project/dist/icon.png');
      await shot('10-damaged');
      await close();
      // The right size, but not the right content.
      fs.writeFileSync(file, Buffer.alloc(fs.statSync(`${file}.away`).size, 1));
      await open({ sac: 1 });
      await button('Set it up again').click();
      await heading('Some files are missing or damaged');
      await says('project/dist/icon.png');
    } finally {
      fs.rmSync(file, { force: true });
      fs.renameSync(`${file}.away`, file);
    }
    assert.ok(fs.statSync(path.join(local, 'dist', 'icon.png')).size > 1000);
  });

  await step('not enough space on the drive', async () => {
    await open({ sac: 1, space: 50_000_000 });
    await button('Set it up again').click();
    await heading('There is not enough space');
    await says('MB on drive C:.');
    await shot('11-space');
    await inside(() => { globalThis.w.space = 0; });
    await button('Try again').click();
    await heading('It is ready');
  });

  await step('the normal version takes the place of a local one only where that is already so', async () => {
    // Smart App Control was switched off since then: the laptop keeps the kind it has.
    await open({ sac: 0 });
    await heading(`Version ${version} is already set up`);
    await button('Set it up again').click();
    await heading('It is ready');
    assert.deepEqual(await calls(), []);
    await close();
    // And a blocked normal version is taken out when the local version comes.
    fs.rmSync(local, { recursive: true, maxRetries: 10, retryDelay: 200 });
    await open({ sac: 1, installed: '1.1.0.0' });
    await heading('Windows blocks the normal version here');
    await button('Set up the local version').click();
    await heading(`Updated to version ${version}`);
    assert.match((await calls())[0], /^\/x \{11111111-/);
    assert.deepEqual(links(), [true, true]);
  });

  await step('removing: it asks, keeps the books, and leaves nothing else behind', async () => {
    const release = await hold(path.join(books, 'lockfile'));
    await open({}, { from: local, args: ['--remove'] });
    await heading('Remove the software from this computer?');
    assert.equal(await focused(), 'Keep it');
    await says('Your books, backups and documents are kept.');
    await shot('12-remove');
    await button('Remove').click();
    await heading('The software is open');
    await release();
    await closes(() => page.keyboard.press('Escape'));
    assert.ok(fs.existsSync(path.join(local, 'installed.json')) && links()[0], 'Escape keeps it');

    await open({}, { from: local, args: ['--remove'] });
    await button('Remove').click();
    await heading('It is removed');
    await says(books);
    await shot('13-removed');
    assert.deepEqual([links(), registry()], [[false, false], '']);
    await closes(() => button('Close').click());
    for (let i = 0; i < 150 && fs.existsSync(local); i++) await new Promise((r) => setTimeout(r, 200));
    assert.equal(fs.existsSync(local), false, 'the program files are gone');
    assert.equal(fs.readdirSync(path.join(place, 'temp')).filter((f) => f.endsWith('.cmd')).length, 0);
  });
} finally {
  await app?.close().catch(() => undefined);
  try { execFileSync('reg.exe', ['delete', KEY, '/f'], { stdio: 'ignore' }); } catch { /* not there */ }
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
console.log(failed.length ? `\n${failed.length} of ${passed + failed.length} Setup checks FAILED: ${failed.join('; ')}` : `\nAll ${passed} Setup checks passed`);
process.exit(failed.length ? 1 : 0);
