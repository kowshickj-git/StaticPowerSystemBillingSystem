// Bundles tests/*.test.ts and runs them on Electron's own Node, which has the same SQLite the app uses.
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electron = createRequire(import.meta.url)('electron');
const out = path.join(root, '.cache', 'tests');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const only = process.argv[2];
const files = readdirSync(path.join(root, 'tests')).filter((f) => f.endsWith('.test.ts') && (!only || f.includes(only)));
await build({
  entryPoints: files.map((f) => path.join(root, 'tests', f)),
  outdir: out, outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', format: 'cjs', target: 'node22',
  sourcemap: 'inline', external: ['electron'], alias: { '@shared': path.join(root, 'src/shared') }, logLevel: 'error',
});

let failed = 0;
for (const f of files) {
  console.log(`\n== ${f}`);
  const r = spawnSync(electron, ['--enable-source-maps', path.join(out, f.replace(/\.ts$/, '.cjs'))], {
    stdio: 'inherit', cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_NO_WARNINGS: '1' },
  });
  if (r.status !== 0) failed++;
}
console.log(failed ? `\n${failed} test file(s) FAILED` : '\nAll test files passed');
process.exit(failed ? 1 : 0);
