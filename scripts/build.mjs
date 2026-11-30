// Builds the app into dist/: the main process, the preload script and the screens.
// It builds into a new folder first and swaps it in at the end, so a failed build never
// damages the version that is already there. OUT_DIR builds somewhere else instead.
import react from '@vitejs/plugin-react';
import { build as esbuild } from 'esbuild';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as vite } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(root, process.env.OUT_DIR ?? 'dist');
const work = `${out}.new`;
const shared = path.join(root, 'src/shared');
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const remove = (dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

remove(work);
mkdirSync(work, { recursive: true });

/** Every source file that ends up inside the app, so the licences of the libraries can be included. */
const inputs = new Set();
const collect = { name: 'collect', generateBundle() { for (const id of this.getModuleIds()) inputs.add(id); } };

const common = {
  bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'], alias: { '@shared': shared },
  minifySyntax: true, minifyWhitespace: true, logLevel: 'warning', legalComments: 'none', metafile: true, absWorkingDir: root,
};
const [main, preload] = await Promise.all([
  esbuild({ ...common, entryPoints: [path.join(root, 'src/main/index.ts')], outfile: path.join(work, 'main/app.cjs') }),
  esbuild({ ...common, entryPoints: [path.join(root, 'src/preload/index.ts')], outfile: path.join(work, 'preload/index.cjs') }),
  esbuild({ ...common, entryPoints: [path.join(root, 'src/main/start.ts')], outfile: path.join(work, 'main/index.cjs'), external: ['electron', './app.cjs'] }),
  vite({
    root: path.join(root, 'src/renderer'), configFile: false, logLevel: 'warn', plugins: [react(), collect], resolve: { alias: { '@shared': shared } },
    build: { outDir: path.join(work, 'renderer'), emptyOutDir: true, target: 'chrome140', chunkSizeWarningLimit: 3000, assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  }),
]);
for (const result of [main, preload]) for (const file of Object.keys(result.metafile.inputs)) inputs.add(path.resolve(root, file));

copyFileSync(path.join(root, 'build/icon.png'), path.join(work, 'icon.png'));
writeFileSync(path.join(work, 'licenses.txt'), licenses(inputs));
writeFileSync(path.join(work, 'version.txt'), version);

// Swap the finished build in. If something is holding the old folder open, copy over it instead.
const old = `${out}.old`;
remove(old);
try {
  if (existsSync(out)) renameSync(out, old);
  renameSync(work, out);
  remove(old);
} catch {
  if (!existsSync(out) && existsSync(old)) renameSync(old, out);
  cpSync(work, out, { recursive: true, force: true });
  remove(work);
}
console.log(`Built ${path.relative(root, out) || out} (version ${version})`);

/** The licence text of every library that is built into the app. Their licences ask for this. */
function licenses(files) {
  const packages = new Map();
  for (const file of files) {
    const at = file.replace(/\\/g, '/').replace(/\0.*$/, '').split('?')[0];
    const m = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(at);
    if (!m || packages.has(m[1]) || !existsSync(path.join(m[1], 'package.json'))) continue;
    const info = JSON.parse(readFileSync(path.join(m[1], 'package.json'), 'utf8'));
    const text = readdirSync(m[1]).filter((f) => /^(licen[cs]e|copying|notice)(\.|-|$)/i.test(f)).sort().map((f) => readFileSync(path.join(m[1], f), 'utf8').trim()).join('\n\n');
    packages.set(m[1], { name: `${info.name} ${info.version}`, license: typeof info.license === 'string' ? info.license : info.license?.type ?? info.licenses?.map((l) => l.type).join(', ') ?? 'see its website', text });
  }
  const unique = [...new Map([...packages.values()].map((p) => [p.name, p])).values()].sort((a, b) => a.name.localeCompare(b.name));
  return [
    'Static Power System Billing Software uses the open-source libraries listed here.',
    'Electron and Chromium have their own licence files next to the program.',
    ...unique.map((p) => `${'='.repeat(80)}\n${p.name} (${p.license})\n${'='.repeat(80)}\n\n${p.text || `Licence: ${p.license}`}`),
  ].join('\n\n').replace(/\r\n/g, '\n');
}
