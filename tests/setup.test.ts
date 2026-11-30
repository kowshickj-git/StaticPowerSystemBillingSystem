import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { damagedFiles, foldersOf, freeSpace, fullPath, installLocal, isOpen, missingFiles, readManifest, readReceipt, removalScript, RUNTIME, safePath, samePath, SetupError } from '../src/setup/files';
import { compareVersions, type FileEntry, type Manifest } from '../src/setup/types';
import { msiProblem, parseReg, run } from '../src/setup/windows';

// Electron opens .asar files as if they were folders. Setup treats them as files.
process.noAsar = true;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sps-setup-'));
after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

let count = 0;
const none = () => undefined;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const read = (...p: string[]) => fs.readFileSync(path.join(...p), 'utf8');

/** An unpacked ZIP with a few small files, in a folder whose name has spaces and other letters. */
function zip(version: string, extra: Record<string, string> = {}): { base: string; manifest: Manifest } {
  const base = path.join(temp, `ZIP (${++count}) தமிழ் & co`, `Software ${version}`);
  const content: Record<string, string> = {
    [RUNTIME]: `program ${version}`, 'dist/main/index.cjs': `code ${version}`, 'dist/icon.png': 'picture', 'package.json': `{"version":"${version}"}`, 'setup/main.cjs': 'setup',
    'node_modules/electron/dist/resources/default_app.asar': 'asar', 'User guide.html': 'guide', ...extra,
  };
  const files: FileEntry[] = [];
  const put = (p: string, text: string, to?: string) => {
    fs.mkdirSync(path.dirname(path.join(base, p)), { recursive: true });
    fs.writeFileSync(path.join(base, p), text);
    files.push({ path: p, size: Buffer.byteLength(text), sha256: sha(text), ...(to ? { to } : {}) });
  };
  for (const [p, text] of Object.entries(content)) put(p.startsWith('setup/') ? p : `project/${p}`, text, p);
  put('project/README.md', 'not needed to run it');
  put('setup/installer.msi', 'msi');
  const manifest: Manifest = { version, msi: 'setup/installer.msi', files };
  fs.writeFileSync(path.join(base, 'setup', 'files.json'), JSON.stringify(manifest));
  return { base, manifest };
}
const place = () => path.join(temp, `AppData ${++count} é`, 'Programs', 'Software local version');
const listed = (dir: string): string[] => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).replace(/\\/g, '/')).sort();

test('versions are compared as numbers', () => {
  assert.ok(compareVersions('1.10.0', '1.9.0') > 0);
  assert.ok(compareVersions('1.2.0', '1.2.1') < 0);
  assert.equal(compareVersions('1.2.0', '1.2.0.0'), 0);
  assert.ok(compareVersions('2.0.0', '1.99.99.99') > 0);
});

test('only plain names inside the folder are accepted', () => {
  for (const ok of ['a', 'User guide.html', '.github/workflows/windows.yml', 'node_modules/electron/dist/electron.exe', 'a@1.0+2/b-c_d.txt']) assert.ok(safePath(ok), ok);
  for (const bad of ['', '/a', 'a/', '../a', 'a/../b', 'a/./b', 'C:/a', 'C:a', 'a\\b', 'a//b', 'a%b', 'a"b', 'a&b', 'a|b', 'a\nb', 'x.', 'x ', 'a. /b', 'ä']) assert.ok(!safePath(bad), JSON.stringify(bad));
  const { base, manifest } = zip('1.2.0');
  for (const change of [{ to: '../../outside.txt' }, { path: '..\\outside.txt' }, { to: 'C:/Windows/x' }]) {
    fs.writeFileSync(path.join(base, 'setup', 'files.json'), JSON.stringify({ ...manifest, files: [{ ...manifest.files[0], ...change }] }));
    assert.throws(() => readManifest(base), SetupError);
  }
  assert.throws(() => removalScript(['a', '../b']), SetupError);
});

test('missing and damaged files are found before anything is done', async () => {
  const { base, manifest } = zip('1.2.0');
  const seen: number[] = [];
  assert.deepEqual(await damagedFiles(base, manifest.files, 'x', (p) => seen.push(p.done / p.total)), []);
  assert.equal(seen.at(-1), 1);
  fs.writeFileSync(path.join(base, 'project/dist/icon.png'), 'pictura'); // same size, other content
  fs.rmSync(path.join(base, 'project/package.json'));
  fs.appendFileSync(path.join(base, 'setup/main.cjs'), 'more');
  assert.deepEqual(missingFiles(base, manifest.files).sort(), ['project/package.json', 'setup/main.cjs']);
  assert.deepEqual((await damagedFiles(base, manifest.files, 'x', none)).sort(), ['project/dist/icon.png', 'project/package.json', 'setup/main.cjs']);
});

test('a first set-up copies exactly the listed files', async () => {
  const { base, manifest } = zip('1.2.0');
  const target = place();
  const seen: number[] = [];
  await installLocal(base, readManifest(base), target, 'x', (p) => seen.push(p.done / p.total));
  const wanted = manifest.files.filter((f) => f.to).map((f) => f.to!);
  assert.deepEqual(listed(target), [...wanted, 'installed.json'].sort());
  assert.ok(!wanted.includes('README.md'));
  assert.deepEqual([read(target, RUNTIME), readReceipt(target)?.version, seen.at(-1)], ['program 1.2.0', '1.2.0', 1]);
  assert.deepEqual(fs.readdirSync(path.dirname(target)), [path.basename(target)], 'nothing is left next to it');
});

test('files that were downloaded do not keep the internet mark', async () => {
  const { base } = zip('1.2.0');
  const from = path.join(base, 'project', RUNTIME);
  fs.writeFileSync(`${from}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3');
  const target = place();
  await installLocal(base, readManifest(base), target, 'x', none);
  assert.ok(fs.existsSync(`${from}:Zone.Identifier`) && !fs.existsSync(`${path.join(target, RUNTIME)}:Zone.Identifier`));
});

test('an update replaces the program, removes what is no longer used, and keeps a person\'s own files', async () => {
  const target = place();
  const first = zip('1.1.0', { 'dist/old/only-here.cjs': 'old' });
  await installLocal(first.base, readManifest(first.base), target, 'x', none);
  fs.writeFileSync(path.join(target, 'my notes.txt'), 'mine');
  fs.mkdirSync(path.join(target, 'dist', 'my folder'));
  fs.writeFileSync(path.join(target, 'dist', 'my folder', 'invoice.pdf'), 'mine too');
  const second = zip('1.2.0', { 'dist/new.cjs': 'new' });
  await installLocal(second.base, readManifest(second.base), target, 'x', none);
  assert.equal(read(target, 'dist/main/index.cjs'), 'code 1.2.0');
  assert.ok(!fs.existsSync(path.join(target, 'dist/old')));
  assert.deepEqual([read(target, 'my notes.txt'), read(target, 'dist/my folder/invoice.pdf'), read(target, 'dist/new.cjs')], ['mine', 'mine too', 'new']);
  assert.deepEqual(fs.readdirSync(path.dirname(target)), [path.basename(target)]);
  // Setting the same version up again repairs it.
  fs.writeFileSync(path.join(target, 'dist/main/index.cjs'), 'broken');
  fs.rmSync(path.join(target, RUNTIME));
  await installLocal(second.base, readManifest(second.base), target, 'x', none);
  assert.deepEqual([read(target, 'dist/main/index.cjs'), read(target, RUNTIME), read(target, 'my notes.txt')], ['code 1.2.0', 'program 1.2.0', 'mine']);
});

test('if something goes wrong, the earlier version stays as it was', async () => {
  const target = place();
  const first = zip('1.1.0');
  await installLocal(first.base, readManifest(first.base), target, 'x', none);
  const before = listed(target).map((f) => [f, read(target, f)]);
  const same = () => assert.deepEqual(listed(target).map((f) => [f, read(target, f)]), before);

  // A file that changes while it is being copied.
  const second = zip('1.2.0');
  const manifest = readManifest(second.base);
  fs.writeFileSync(path.join(second.base, 'project/dist/icon.png'), 'pictura');
  await assert.rejects(installLocal(second.base, manifest, target, 'x', none), /This file is damaged: project\/dist\/icon\.png/);
  same();
  // A file that disappears, for example when the pen drive is pulled out.
  fs.rmSync(path.join(second.base, 'project/package.json'));
  await assert.rejects(installLocal(second.base, manifest, target, 'x', none));
  same();
  // The disk is full, or anything else, half-way through.
  const third = zip('1.2.0');
  await assert.rejects(installLocal(third.base, readManifest(third.base), target, 'x', (p) => { if (p.done > p.total / 2) throw new Error('disk full'); }), /disk full/);
  same();
  assert.deepEqual(fs.readdirSync(path.dirname(target)), [path.basename(target)], 'no half-copied folder is left');

  // A program that keeps a file of the old version open: nothing is replaced.
  const held = fs.openSync(path.join(target, 'held.txt'), 'w');
  const holder = execHold(path.join(target, 'dist', 'icon.png'));
  try {
    await holder.ready;
    await assert.rejects(installLocal(third.base, readManifest(third.base), target, 'x', none), /The earlier version is in use/);
  } finally {
    await holder.stop();
    fs.closeSync(held);
    fs.rmSync(path.join(target, 'held.txt'), { maxRetries: 10, retryDelay: 200 });
  }
  same();
});

/** Another program that has a file open and does not share it. */
function execHold(file: string): { ready: Promise<void>; stop: () => Promise<void> } {
  const ps = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = spawn(ps, ['-NoProfile', '-NonInteractive', '-Command', "$f = [IO.File]::Open($env:SPS_HOLD, 'Open', 'Read', 'None'); 'held'; [Console]::In.ReadLine() | Out-Null; $f.Close()"], { env: { ...process.env, SPS_HOLD: file }, stdio: ['pipe', 'pipe', 'inherit'] });
  const ready = new Promise<void>((resolve, reject) => {
    child.stdout.on('data', (d: Buffer) => { if (String(d).includes('held')) resolve(); });
    child.on('exit', () => reject(new Error('the holder stopped')));
  });
  return { ready, stop: () => new Promise((resolve) => { child.on('exit', () => resolve()); child.stdin.end('\n'); }) };
}

test('a power cut between the two last steps of an update is repaired', async () => {
  const target = place();
  const first = zip('1.1.0');
  await installLocal(first.base, readManifest(first.base), target, 'x', none);
  fs.writeFileSync(path.join(target, 'my notes.txt'), 'mine');
  // The old version had been moved away, and the new one was not in place yet.
  fs.renameSync(target, `${target}.old`);
  fs.mkdirSync(path.join(`${target}.new`, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(`${target}.new`, 'dist', 'half.cjs'), 'half');
  const second = zip('1.2.0');
  await installLocal(second.base, readManifest(second.base), target, 'x', none);
  assert.deepEqual([readReceipt(target)?.version, read(target, 'my notes.txt')], ['1.2.0', 'mine']);
  assert.deepEqual(fs.readdirSync(path.dirname(target)), [path.basename(target)]);

  // A leftover that cannot be removed, because it has something else in it, does not stop a later update.
  fs.mkdirSync(`${target}.old`);
  fs.writeFileSync(path.join(`${target}.old`, 'unknown.txt'), 'kept');
  const third = zip('1.3.0');
  await installLocal(third.base, readManifest(third.base), target, 'x', none);
  assert.deepEqual([readReceipt(target)?.version, read(`${target}.old`, 'unknown.txt')], ['1.3.0', 'kept']);
});

test('removing takes away only what was put there', async () => {
  const target = place();
  const { base } = zip('1.2.0');
  await installLocal(base, readManifest(base), target, 'x', none);
  fs.writeFileSync(path.join(target, 'dist', 'my own.txt'), 'mine');
  const next = path.join(path.dirname(target), 'Another program');
  fs.mkdirSync(next);
  fs.writeFileSync(path.join(next, 'file.txt'), 'other');
  const script = path.join(temp, 'remove.cmd');
  const text = removalScript(readReceipt(target)!.files);
  assert.ok(!/rmdir[^\n]*\/s|rd[^\n]*\/s|\*/i.test(text), 'it never removes a folder with everything in it');
  fs.writeFileSync(script, text);
  const cmd = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe');
  const remove = (dir: string) => spawnSync(cmd, ['/d', '/s', '/c', `""${script}""`], { env: { ...process.env, SPS_REMOVE: dir }, windowsVerbatimArguments: true, stdio: 'pipe' }).status;
  remove(target);
  assert.deepEqual(listed(target), ['dist/my own.txt']);
  assert.equal(read(next, 'file.txt'), 'other');
  assert.ok(!fs.existsSync(script), 'the script removes itself');

  // Without anything of the person's own, the folder goes too.
  const clean = place();
  await installLocal(base, readManifest(base), clean, 'x', none);
  fs.writeFileSync(script, text);
  remove(clean);
  assert.ok(!fs.existsSync(clean));

  // It does nothing in a folder that Setup did not make.
  const foreign = path.join(temp, 'foreign');
  fs.mkdirSync(path.join(foreign, 'dist', 'main'), { recursive: true });
  fs.writeFileSync(path.join(foreign, 'dist', 'main', 'index.cjs'), 'not ours');
  fs.writeFileSync(script, text);
  assert.equal(remove(foreign), 1);
  assert.equal(read(foreign, 'dist/main/index.cjs'), 'not ours');
});

test('a folder is recognised in its short form too', () => {
  const long = path.join(temp, 'A folder with a long name');
  fs.mkdirSync(long);
  const cmd = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe');
  const short = spawnSync(cmd, ['/d', '/s', '/c', `"for %I in ("${long}") do @echo %~sI"`], { windowsVerbatimArguments: true, encoding: 'utf8' }).stdout.trim();
  assert.ok(samePath(long, long.toUpperCase()));
  assert.ok(!samePath(long, `${long} 2`));
  // Some drives do not make short names. Then both forms are the same.
  assert.ok(samePath(short, long), short);
  assert.equal(fullPath(short).toLowerCase(), fullPath(long).toLowerCase());
  assert.equal(fullPath(path.join(temp, 'not', 'there')), path.join(temp, 'not', 'there'));
  console.log(`# short form: ${/~\d/.test(path.basename(short)) ? 'tested' : 'not available on this drive'}`);
});

test('folders are removed from the inside out', () => {
  assert.deepEqual(foldersOf(['a/b/c.txt', 'a/d.txt', 'e.txt', 'f/g/h/i.txt']), ['f/g/h', 'f/g', 'a/b', 'f', 'a']);
});

test('a receipt that is not ours, or is damaged, is never used', () => {
  const dir = path.join(temp, 'receipts');
  fs.mkdirSync(dir);
  const put = (x: unknown) => fs.writeFileSync(path.join(dir, 'installed.json'), typeof x === 'string' ? x : JSON.stringify(x));
  assert.equal(readReceipt(dir), null);
  for (const bad of ['{', '[]', { id: 'other', version: '1.0.0', files: [] }, { id: 'com.staticpowersystems.billing', version: 1, files: [] }, { id: 'com.staticpowersystems.billing', version: '1.0.0', files: ['../../x'] }]) {
    put(bad);
    assert.equal(readReceipt(dir), null, JSON.stringify(bad));
  }
});

test('an open copy of the software is recognised without touching its books', () => {
  const dir = path.join(temp, 'books');
  assert.equal(isOpen(dir), false);
  assert.equal(fs.existsSync(dir), false, 'looking does not create anything');
  assert.ok(freeSpace(path.join(dir, 'not', 'there')) > 0);
});

test('Windows\' answers are understood', async () => {
  const keys = parseReg('\r\nHKEY_CURRENT_USER\\Software\\X\\{1ED01992-CA95-5843-A701-B2747CCB32DF}\r\n    DisplayName    REG_SZ    Static Power System Billing Software\r\n    Empty    REG_SZ    \r\n    NoModify    REG_DWORD    0x1\r\n\r\nHKEY_CURRENT_USER\\Software\\Y\r\n    A B    REG_SZ    1    2\r\n\r\nEnd of search: 3 match(es) found.\r\n');
  assert.deepEqual(keys, [
    { key: 'HKEY_CURRENT_USER\\Software\\X\\{1ED01992-CA95-5843-A701-B2747CCB32DF}', values: { DisplayName: 'Static Power System Billing Software', Empty: '', NoModify: '0x1' } },
    { key: 'HKEY_CURRENT_USER\\Software\\Y', values: { 'A B': '1    2' } },
  ]);
  assert.deepEqual(parseReg('ERROR: The system was unable to find the specified registry key or value.'), []);
  const at = (code: number) => msiProblem({ code, out: '', problem: '' });
  assert.deepEqual([at(0), at(3010), at(1641)], [null, null, null]);
  assert.deepEqual([at(1625)?.blocked, at(1603)?.blocked, at(1618)?.blocked, at(-1)?.blocked], [true, false, false, true]);
  assert.match(at(1603)!.text, /code 1603/);
  const missing = await run(path.join(temp, 'no such program.exe'), []);
  assert.equal(missing.code, -1);
  const cmd = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe');
  assert.equal((await run(cmd, ['/d', '/c', 'exit 5'])).code, 5);
  assert.deepEqual([(await run(cmd, ['/d', '/c', 'ping -n 30 127.0.0.1'], 700)).problem], ['It took too long.']);
});
