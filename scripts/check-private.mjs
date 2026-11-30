// Run this before every push: npm run check-private
// It looks through everything Git would upload, and through the built app, for private
// details: the lines of private/never-publish.txt (which is never uploaded itself), and
// anything shaped like a GSTIN, a bank account, a phone number or an email address.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

const list = path.join(root, 'private', 'never-publish.txt');
const secrets = existsSync(list) ? readFileSync(list, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')) : [];
if (!secrets.length) console.log('Note: private/never-publish.txt was not found, so only general patterns are checked.');

const walk = (dir) => (existsSync(dir) ? readdirSync(dir).flatMap((n) => { const f = path.join(dir, n); return statSync(f).isDirectory() ? walk(f) : [f]; }) : []);
const tracked = git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(Boolean).map((f) => path.join(root, f)).filter(existsSync);
const built = [...walk(path.join(root, 'dist')), path.join(root, 'release/win-unpacked/resources/app.asar')].filter(existsSync);

/** The GSTINs made up for the demo and the tests, and the one used as the example in GST documentation. */
const MADE_UP = /^\d\d(AAAAA\d{4}A|AAAPA0000A|BBBPB1111B|AAPFU0939F)/;
const PATTERNS = [
  ['GSTIN', /\b\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]\b/gi, (m) => MADE_UP.test(m.toUpperCase())],
  ['IFSC code', /\b[A-Z]{4}0[A-Z0-9]{6}\b/g, (m) => /^(DEMO|EXMP)0/.test(m)],
  // Made-up e-Way bill numbers in the tests start 1234567890 or with one digit repeated.
  ['long number', /(?<![\w.])\d{11,18}(?![\w.])/g, (m) => /^0+$|^1234567890|^(\d)\1{3}/.test(m) || ['919876543210', '99998999999000'].includes(m)],
  ['phone number', /(?<![\w.])(?:\+?91[ -]?)?[6-9]\d{4}[ -]?\d{5}(?![\w.])/g, (m) => ['9800000000', '9876543210'].includes(m.replace(/\D/g, '').slice(-10))],
  ['email address', /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi, (m) => /@example\.com$|^noreply@anthropic\.com$/i.test(m)],
  ['folder on a computer', /[A-Z]:\\{1,2}Users\\{1,2}[\w.-]+/gi, () => false],
];
const problems = [];
const show = (f) => path.relative(root, f).replace(/\\/g, '/');

for (const file of [...tracked, ...built]) {
  const data = readFileSync(file);
  for (const text of [data.toString('utf8'), data.toString('utf16le')]) {
    const flat = squash(text);
    for (const s of secrets) if (flat.includes(squash(s)) || squash(show(file)).includes(squash(s))) problems.push(`${show(file)}: contains "${s}"`);
  }
  const isText = /\.(ts|tsx|mjs|cjs|js|json|md|html|css|yml|cmd|ps1|txt)$/i.test(file) || /(^|[\\/])\.git(ignore|attributes)$/.test(file);
  if (tracked.includes(file) && !isText && !/^(build|docs)\//.test(show(file))) problems.push(`${show(file)}: only text files belong here`);
  if (!tracked.includes(file) || !isText || show(file) === 'package-lock.json') continue;
  const text = data.toString('utf8');
  for (const [what, shape, allowed] of PATTERNS) for (const [m] of text.matchAll(shape)) if (!allowed(m)) problems.push(`${show(file)}: ${what} "${m}"`);
  if (/data:image\/(png|jpe?g);base64,[A-Za-z0-9+/]{200}/.test(text)) problems.push(`${show(file)}: has a picture inside it`);
}
// The names and addresses in the history are uploaded too.
let people = '';
try { people = git('log', '--all', '--format=%an <%ae>%n%cn <%ce>%n%b%s'); } catch { /* nothing committed yet */ }
for (const [m] of people.matchAll(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi)) if (!/@users\.noreply\.github\.com$|^noreply@(anthropic|github)\.com$/i.test(m)) problems.push(`commit history: email address "${m}"`);
for (const s of secrets) if (squash(people).includes(squash(s))) problems.push(`commit history: contains "${s}"`);

const unique = [...new Set(problems)];
console.log(unique.length ? unique.map((p) => `PRIVATE  ${p}`).join('\n') : `Nothing private found in ${tracked.length} files to upload and ${built.length} built files (${secrets.length} private details checked).`);
process.exit(unique.length ? 1 : 0);
