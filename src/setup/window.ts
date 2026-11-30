import { APP_NAME, type Bridge, type Installed, type Kind, type Page, type Progress } from './types';

/** The Setup window's pages. All of its work is done in main.ts. */
const setup = (window as unknown as { setup: Bridge }).setup;
const main = document.getElementById('page')!;
const foot = document.getElementById('buttons')!;

type Child = Node | string | false | null | undefined;
function el(tag: string, cls: string, ...children: Child[]): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const c of children) if (c) e.append(c);
  return e;
}
const h = (text: string) => el('h2', '', text);
const p = (...children: Child[]) => el('p', '', ...children);
const soft = (...children: Child[]) => el('p', 'soft', ...children);
const b = (text: string) => el('b', '', text);
const note = (kind: string, ...children: Child[]) => el('div', `note ${kind}`, ...children);
const points = (...items: string[]) => el('ul', 'points', ...items.map((t) => el('li', '', t)));

interface Action { label: string; run: () => unknown; primary?: boolean; left?: boolean; /** Has the keyboard, instead of the suggested one. */ safe?: boolean }
let escape: (() => unknown) | null = null;

function show(content: Child[], actions: Action[]): void {
  main.replaceChildren(...content.filter((c): c is Node => c instanceof Node));
  foot.replaceChildren(...actions.map((a) => {
    const button = el('button', [a.primary && 'primary', a.left && 'left', a.safe && 'safe'].filter(Boolean).join(' '), a.label) as HTMLButtonElement;
    button.type = 'button';
    button.addEventListener('click', () => { void a.run(); });
    return button;
  }));
  main.scrollTop = 0;
  escape = actions.length ? close : null;
  (foot.querySelector<HTMLButtonElement>('.safe') ?? foot.querySelector<HTMLButtonElement>('.primary') ?? foot.querySelector('button'))?.focus();
}

const close = () => setup.close();
const closeAction = (label = 'Close'): Action => ({ label, run: close });
/** Repeats what was being done, or starts over. */
let last: (() => Promise<Page>) | null = null;
const again: Action = { label: 'Try again', primary: true, run: () => (last ? go(last) : start()) };
const startOver: Action = { ...again, run: () => start() };
const openAction: Action = {
  label: 'Open it', primary: true,
  run: async () => {
    const problem = await setup.openSoftware();
    if (problem) render({ name: 'failed', message: `It could not be opened from here. Use its icon on the desktop. (${problem})`, log: '' });
    else await close();
  },
};
const installAction = (label: string, kind: Kind, primary = true): Action => ({ label, primary, run: () => go(() => setup.install(kind)) });

/* ------------------------------ Working ------------------------------ */

function working(heading: string): void {
  const bar = el('div', 'bar busy', el('i', ''));
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', heading);
  const label = soft(' ');
  label.id = 'step';
  show([h(heading), bar, label, soft('Please do not switch the computer off.')], []);
  onProgress = (x: Progress) => {
    const part = x.total ? Math.min(1, x.done / x.total) : null;
    bar.classList.toggle('busy', part === null);
    (bar.firstElementChild as HTMLElement).style.width = part === null ? '' : `${Math.round(part * 100)}%`;
    if (part === null) bar.removeAttribute('aria-valuenow');
    else bar.setAttribute('aria-valuenow', String(Math.round(part * 100)));
    const text = part === null ? `${x.label}...` : `${x.label}: ${Math.round(part * 100)}%`;
    if (label.textContent !== text) label.textContent = text;
  };
}
let onProgress: (x: Progress) => void = () => undefined;
setup.onProgress((x) => onProgress(x));

let removing = false;
async function go(action: () => Promise<Page>): Promise<void> {
  last = action;
  working(removing ? 'Removing' : 'Setting up');
  try {
    render(await action());
  } catch (e) {
    render({ name: 'failed', message: e instanceof Error ? e.message : String(e), log: '' });
  }
}

/* ------------------------------ Pages ------------------------------ */

let mine = '';
function ready(kind: Kind, installed: Installed | null): void {
  if (!installed) {
    return show([
      h('Set up on this computer'),
      p('It puts the billing software on this computer, with an icon on the desktop.'),
      points('No internet or administrator password is needed.', 'It takes about a minute.', 'Your books stay on this computer. Nothing is sent anywhere.'),
    ], [closeAction('Cancel'), installAction('Set up', kind)]);
  }
  if (installed.version === mine) {
    return show([
      h(`Version ${mine} is already set up`),
      p('Open it from here or from the desktop.'),
      soft('If something is wrong with it, or its icon is missing, set it up again. Your books are kept.'),
    ], [{ ...closeAction(), left: true }, installAction('Set it up again', kind, false), openAction]);
  }
  return show([
    h(`Update version ${installed.version} to ${mine}`),
    p('Your books and settings are kept.'),
    soft('When the new version opens the books for the first time, it makes a safety copy of them. After that, older versions cannot open them, so update every computer that uses the same books.'),
  ], [closeAction('Cancel'), installAction('Update', kind)]);
}

function render(page: Page): void {
  switch (page.name) {
    case 'ready': return ready(page.kind, page.installed);
    case 'newer': return show([
      h('A newer version is already set up'),
      p(`This computer has version ${page.installed.version}. This Setup is for version ${mine}, so there is nothing to do.`),
    ], [closeAction(), openAction]);
    case 'blocked': return show([
      h('Windows blocks the normal version here'),
      page.why === 'smart-app-control'
        ? p(b('Smart App Control'), ' is on. It only allows programs that have a paid signature or that Windows already knows. This software is new and has neither.')
        : p('Windows, or a protection program on this computer, does not allow a new program without a paid signature.'),
      p('You can use the ', b('local version'), ': the same software and the same books. It is run by ', b('Electron'), ', a program Windows knows. Windows allows it because it recognises Electron, not because it has checked this software.'),
      note('', 'Nothing is switched off or changed in Windows. Choose this only if you know who gave you this Setup.'),
    ], [{ ...closeAction('Cancel'), safe: true }, installAction('Set up the local version', 'local')]);
    case 'open': return show([
      h('The software is open'),
      p(`Save your work, close it, and then press Try again.`),
      soft('If you cannot see it, look for its icon at the bottom of the screen.'),
    ], [closeAction('Cancel'), again]);
    case 'damaged': return show([
      h('Some files are missing or damaged'),
      p('The ZIP file was probably not unpacked completely.'),
      p('Right-click the ZIP file, choose ', b('Extract All'), ', and open Setup from the new folder. If it happens again, get the ZIP file once more.'),
      el('div', 'files', ...page.files.map((f) => el('div', '', f))),
    ], [closeAction()]);
    case 'space': return show([
      h('There is not enough space'),
      p(`It needs ${page.needed} MB on drive ${page.drive.replace(/\\$/, '')}. Delete something you do not need, and then press Try again.`),
    ], [closeAction('Cancel'), again]);
    case 'failed': return show([
      h(removing ? 'It could not be removed' : 'It could not be set up'),
      note('bad', el('div', 'text', page.message)),
      soft('Your books were not touched.'),
    ], [...(page.log ? [{ label: 'Show the details file', left: true, run: () => setup.showLog() }] : []), closeAction(), startOver]);
    case 'done': return show([
      el('div', 'tick'),
      h(page.was && page.was.version !== mine ? `Updated to version ${mine}` : 'It is ready'),
      page.noDesktop
        ? p(`Open ${APP_NAME} from the Start menu. Windows did not allow an icon on the desktop.`)
        : p(b(APP_NAME), ' is on your desktop and in the Start menu.'),
      page.was
        ? soft('Your books are as they were.')
        : soft('The first time, a Welcome page opens. Fill in your company, or choose a full backup to bring everything over from your other computer.'),
    ], [closeAction(), openAction]);
    case 'remove': return show([
      h('Remove the software from this computer?'),
      p(`Version ${page.version} and its icons are removed.`),
      note('good', 'Your books, backups and documents are kept. You can set it up again at any time.'),
    ], [{ ...closeAction('Keep it'), safe: true }, { label: 'Remove', primary: true, run: () => go(() => setup.remove()) }]);
    case 'removed': return show([
      el('div', 'tick'),
      h('It is removed'),
      p('Your books are still in this folder:'),
      el('div', 'files', page.books),
    ], [{ ...closeAction(), primary: true }]);
  }
}

async function start(): Promise<void> {
  const info = await setup.info();
  mine = info.version;
  removing = info.removing;
  document.title = removing ? `Remove ${APP_NAME}` : `Set up ${APP_NAME}`;
  document.getElementById('version')!.textContent = removing ? `Version ${mine}` : `Setup, version ${mine}`;
  render(await setup.page());
}

window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && escape) void escape(); });
start().catch((e: unknown) => render({ name: 'failed', message: e instanceof Error ? e.message : String(e), log: '' }));
