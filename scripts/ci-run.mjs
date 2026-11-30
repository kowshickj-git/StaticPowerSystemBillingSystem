// Runs one step of the GitHub build: node scripts/ci-run.mjs <title> <command...>
// Its result, or the end of its output if it fails, is shown on the build's summary page.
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
  const text = tail.replace(/\u001b\[[0-9;]*m/g, '').replace(/\r/g, '').trim();
  const escaped = (s) => s.replace(/%/g, '%25').replace(/\n/g, '%0A');
  if (code === 0) console.log(`\n::notice title=${title}::${escaped(text.split('\n').pop() || 'Passed')}`);
  else console.log(`\n::error title=${title} failed::${escaped(text.slice(-3500))}`);
  process.exit(code ?? 1);
});
