// Makes the one ZIP that sets up the software on any Windows laptop: npm run zip
// Run "npm run dist" first: the installer it makes goes inside.
//
//   <name> <version>/
//     Setup.cmd               what people double-click
//     Read me first.txt
//     User guide.html
//     setup/                  the Setup window, the installer, and the list of all files
//     project/                the whole project, ready to run: source, built app and Electron
import { build as esbuild } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeZip } from './zip.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version, productName } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const artifact = `Static-Power-System-Billing-Software-${version}`;
const release = path.join(root, 'release');
// Tests use other folders: OUT_DIR is the built app, MSI the installer, ZIP the result.
const dist = path.resolve(root, process.env.OUT_DIR ?? 'dist');
const msi = path.resolve(root, process.env.MSI ?? path.join(release, `${artifact}.msi`));
const zip = path.resolve(root, process.env.ZIP ?? path.join(release, `${artifact}-Setup.zip`));
const electron = path.dirname(createRequire(import.meta.url).resolve('electron/package.json'));

const stop = (why) => { console.error(`The ZIP was not made: ${why}`); process.exit(1); };
if (!existsSync(msi)) stop(`${path.relative(root, msi)} is missing. Run "npm run dist" first.`);
if (!existsSync(path.join(dist, 'version.txt')) || readFileSync(path.join(dist, 'version.txt'), 'utf8') !== version) stop(`dist is not version ${version}. Run "npm run dist" first.`);

const walk = (dir, sub = '') => readdirSync(path.join(dir, sub), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(dir, `${sub}${e.name}/`) : [`${sub}${e.name}`])).sort();

/** path in the ZIP -> where it comes from. "to" is where the local version keeps it. */
const entries = [];
const add = (name, from, to) => entries.push({ name, ...(Buffer.isBuffer(from) ? { data: from } : { file: from }), to });

/* ------------------------------ The project ------------------------------ */

const NEEDED = { 'package.json': 'package.json', 'build/icon.ico': 'icon.ico', 'User guide.html': 'User guide.html' };
for (const f of execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\0').filter(Boolean).sort()) {
  if (existsSync(path.join(root, f))) add(`project/${f}`, path.join(root, f), NEEDED[f]);
}
for (const f of walk(dist)) add(`project/dist/${f}`, path.join(dist, f), `dist/${f}`);

// The official Electron, exactly as npm downloaded and checked it. Only two of its languages are used.
for (const f of walk(path.join(electron, 'dist'))) {
  if (/^locales\//.test(f) && !/^locales\/en-(GB|US)\.pak$/.test(f)) continue;
  add(`project/node_modules/electron/dist/${f}`, path.join(electron, 'dist', f), `node_modules/electron/dist/${f}`);
}
for (const f of ['package.json', 'LICENSE', 'path.txt', 'index.js', 'cli.js']) add(`project/node_modules/electron/${f}`, path.join(electron, f), f === 'LICENSE' ? 'node_modules/electron/LICENSE' : undefined);

/* ------------------------------ The Setup window ------------------------------ */

const work = path.join(root, '.cache', 'setup');
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
const src = path.join(root, 'src/setup');
const common = { bundle: true, minifySyntax: true, minifyWhitespace: true, legalComments: 'none', logLevel: 'warning', absWorkingDir: root };
await Promise.all([
  esbuild({ ...common, entryPoints: [path.join(src, 'main.ts')], outfile: path.join(work, 'main.cjs'), platform: 'node', format: 'cjs', target: 'node22', external: ['electron'] }),
  esbuild({ ...common, entryPoints: [path.join(src, 'preload.ts')], outfile: path.join(work, 'preload.cjs'), platform: 'node', format: 'cjs', target: 'node22', external: ['electron'] }),
  esbuild({ ...common, entryPoints: [path.join(src, 'window.ts')], outfile: path.join(work, 'window.js'), platform: 'browser', format: 'iife', target: 'chrome140' }),
]);
writeFileSync(path.join(work, 'package.json'), `${JSON.stringify({ name: 'static-power-system-setup', productName: `${productName} Setup`, version, main: 'main.cjs', private: true }, null, 2)}\n`);
const own = [...walk(work).map((f) => [f, path.join(work, f)]), ['window.html', path.join(src, 'window.html')], ['window.css', path.join(src, 'window.css')], ['icon.png', path.join(root, 'build/icon.png')]];
for (const [f, from] of own) add(`setup/${f}`, from, `setup/${f}`);
const msiName = `setup/${artifact}.msi`;
add(msiName, msi);

/* ------------------------------ The first things people see ------------------------------ */

// Windows' own Notepad and command window expect their line ends.
const windows = (text) => Buffer.from(text.replace(/\r?\n/g, '\r\n'), 'utf8');
add('Setup.cmd', windows(readFileSync(path.join(root, 'Setup.cmd'), 'utf8')));
add('Read me first.txt', windows(readFileSync(path.join(root, 'scripts/read-me-first.txt'), 'utf8').replaceAll('{version}', version)));
add('User guide.html', path.join(root, 'User guide.html'));

/* ------------------------------ The list of files, and the ZIP ------------------------------ */

const safe = /^[\w .@+-]+(\/[\w .@+-]+)*$/;
const files = entries.map((e) => {
  if (!safe.test(e.name) || (e.to && !safe.test(e.to))) stop(`this file name could cause problems on some computers: ${e.name}`);
  const data = e.data ?? readFileSync(e.file);
  return { path: e.name, size: data.length, sha256: createHash('sha256').update(data).digest('hex'), ...(e.to ? { to: e.to } : {}) };
});
for (const must of ['project/dist/main/index.cjs', 'project/node_modules/electron/dist/electron.exe', 'project/node_modules/electron/dist/resources/default_app.asar', 'setup/main.cjs', 'setup/window.js', 'Setup.cmd']) {
  if (!files.some((f) => f.path === must)) stop(`${must} is missing.`);
}
add('setup/files.json', Buffer.from(JSON.stringify({ version, msi: msiName, files }), 'utf8'));

const top = `${productName} ${version}`;
let when = new Date();
try { when = new Date(Number(execFileSync('git', ['log', '-1', '--format=%ct'], { cwd: root, encoding: 'utf8' })) * 1000); } catch { /* not a Git folder */ }
mkdirSync(path.dirname(zip), { recursive: true });
const size = writeZip(zip, entries.map((e) => ({ ...e, name: `${top}/${e.name}`, store: e.name.endsWith('.msi') })), when);
const sha = createHash('sha256').update(readFileSync(zip)).digest('hex');
const local = files.filter((f) => f.to).reduce((n, f) => n + f.size, 0);
console.log(`Made ${path.basename(zip)}: ${(size / 1e6).toFixed(0)} MB, ${entries.length} files, ${(local / 1e6).toFixed(0)} MB for the local version, SHA-256 ${sha}`);
if (statSync(zip).size !== size) stop('the ZIP was not written completely.');
