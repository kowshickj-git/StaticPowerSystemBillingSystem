import { app, BrowserWindow, ipcMain, Menu, nativeTheme, shell } from 'electron';
import path from 'node:path';
import { fullPath } from './files';
import { Setup, type Places } from './setup';
import { APP_ID, APP_NAME, EXIT, type Kind, type Page, type Progress } from './types';

/**
 * The Setup window. Setup.cmd opens it from the unpacked ZIP, and Settings > Apps opens it
 * with --remove from the local version's own folder.
 *   --silent   no window; the exit code tells the result (see EXIT)
 *   --local    with --silent: the local version, without being asked
 */

// Electron opens .asar files as if they were folders. Here they are only files to copy.
process.noAsar = true;
// Tests use their own folders, so nothing is ever put on a real desktop.
const test = process.env.SPS_SETUP_DIR ? fullPath(process.env.SPS_SETUP_DIR) : '';
const roaming = app.getPath('appData');
const machine = fullPath(process.env.LOCALAPPDATA ?? path.join(app.getPath('home'), 'AppData', 'Local'));
const temp = test ? path.join(test, 'temp') : path.join(app.getPath('temp'), 'Static Power System Setup');
const places: Places = {
  desktop: test ? path.join(test, 'Desktop') : app.getPath('desktop'),
  startMenu: test ? path.join(test, 'Start Menu') : path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  local: path.join(test || machine, 'Programs', `${APP_NAME} local version`),
  program: path.join(test || machine, 'Programs', APP_NAME, `${APP_NAME}.exe`),
  books: path.join(test || roaming, APP_NAME),
  temp,
  registry: test ? 'HKCU\\Software\\SPS Setup Test' : 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
};

const silent = process.argv.includes('--silent');
const removing = process.argv.includes('--remove');
app.setName(`${APP_NAME} Setup`);
app.setPath('userData', path.join(temp, 'window'));
app.setAppUserModelId(`${APP_ID}.setup`);
app.disableHardwareAcceleration();

const base = path.resolve(__dirname, '..');
let setup: Setup;
let win: BrowserWindow | null = null;
let busy = false;

process.on('uncaughtException', (e) => setup?.log(`uncaught: ${e.stack ?? e}`));
process.on('unhandledRejection', (e) => setup?.log(`unhandled: ${e instanceof Error ? e.stack : String(e)}`));

const firstPage = async (): Promise<Page> => (removing ? setup.removePage() : setup.page());

async function work(action: () => Promise<Page>): Promise<Page> {
  if (busy) throw new Error('It is already working.');
  busy = true;
  try {
    return await action();
  } finally {
    busy = false;
    win?.setProgressBar(-1);
  }
}

async function withoutWindow(): Promise<void> {
  let page = await firstPage();
  if (page.name === 'remove') page = await setup.remove();
  else if (page.name === 'ready') page = await setup.install(process.argv.includes('--local') ? 'local' : page.kind);
  else if (page.name === 'blocked' && process.argv.includes('--local')) page = await setup.install('local');
  setup.log(`result: ${JSON.stringify(page)}`);
  console.log(JSON.stringify(page));
  app.exit(EXIT[page.name]);
}

function createWindow(): void {
  win = new BrowserWindow({
    title: removing ? `Remove ${APP_NAME}` : `Set up ${APP_NAME}`, width: 640, height: 470, useContentSize: true, resizable: false, maximizable: false, fullscreenable: false, show: false,
    backgroundColor: '#ffffff', icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, devTools: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.once('ready-to-show', () => win?.show());
  // Half-way through is the wrong moment to stop.
  win.on('close', (e) => { if (busy) e.preventDefault(); });
  win.on('closed', () => { win = null; });
  void win.loadFile(path.join(__dirname, 'window.html'));
}

function installApi(): void {
  const handle = (name: string, fn: (arg?: unknown) => unknown) => ipcMain.handle(name, (event, arg: unknown) => {
    if (event.sender !== win?.webContents) throw new Error('Not allowed.');
    return fn(arg);
  });
  handle('info', () => ({ version: app.getVersion(), removing }));
  handle('page', firstPage);
  handle('install', (kind) => work(() => setup.install(kind === 'local' ? 'local' : ('normal' satisfies Kind))));
  handle('remove', () => work(() => setup.remove()));
  handle('open', async () => {
    const file = setup.opener();
    const problem = file ? await shell.openPath(file) : 'The icon was not found.';
    if (problem) setup.log(`open: ${problem}`);
    return problem;
  });
  handle('log', () => shell.showItemInFolder(setup.logFile));
  handle('close', () => win?.close());
  setup.onProgress((p: Progress) => {
    win?.webContents.send('progress', p);
    win?.setProgressBar(p.total ? Math.min(1, p.done / p.total) : 2);
  });
}

if (!silent && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    nativeTheme.themeSource = 'light';
    setup = new Setup(base, places, shell);
    if (silent) return withoutWindow();
    installApi();
    createWindow();
    return undefined;
  });
}
