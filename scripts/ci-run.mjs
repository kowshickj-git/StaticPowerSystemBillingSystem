// Runs one step of the GitHub build: node scripts/ci-run.mjs <title> <command...>
// If it fails, the end of its output is shown on the build's summary page.
import { spawn } from 'node:child_process';

const [title, ...command] = process.argv.slice(2);
const quote = (a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
const child = spawn(command.map(quote).join(' '), { shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
let tail = '';
for (const stream of ['stdout', 'stderr']) {
  child[stream].on('data', (data) => {
    process[stream].write(data);
    tail = (tail + data).slice(-6000);
  });
}
child.on('close', (code) => {
  if (code !== 0) {
    const text = tail.replace(/\u001b\[[0-9;]*m/g, '').trim().slice(-3500).replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A');
    console.log(`\n::error title=${title} failed::${text}`);
  }
  process.exit(code ?? 1);
});
