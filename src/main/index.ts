import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, session as electronSession, shell } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { EWAY_PORTAL } from '@shared/eway';
import { createApi, type Desktop } from './api';
import { Companies } from './companies';
import { AppError } from './db';
import { printer } from './printer';
import { installProtocol, registerScheme, SCHEME } from './protocol';
import { autoBackup } from './services/backup';
import { attachmentFile, friendlyFileError } from './services/files';
import { readWindowState, saveWindowState } from './windowState';

const APP_NAME = 'Static Power System Billing Software';

// Tests use their own folders, so they can never touch real books. start.ts has already moved the data folder.
const testData = process.env.SPS_DATA_DIR;
const testDocs = process.env.SPS_DOCS_DIR;
app.setName(APP_NAME);
app.setAppUserModelId('com.staticpowersystems.billing');
// Dates in date boxes read day-month-year.
app.commandLine.appendSwitch('lang', 'en-IN');
registerScheme();

let win: BrowserWindow | null = null;
let companies: Companies;
let dirty = false;
let quitting = false;

const windowFile = (): string => path.join(app.getPath('userData'), 'window.json');
const logFile = (): string => path.join(app.getPath('userData'), 'error.log');
function logError(where: string, error: unknown): void {
  try {
    const text = error instanceof Error ? error.stack ?? error.message : String(error);
    const size = fs.statSync(logFile(), { throwIfNoEntry: false })?.size ?? 0;
    if (size > 2_000_000) fs.renameSync(logFile(), `${logFile()}.old`);
    fs.appendFileSync(logFile(), `${new Date().toISOString()} [${where}] ${text}\n`);
  } catch { /* logging must never cause another problem */ }
}

function copyFileToClipboard(target: string): Promise<void> {
  const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve) => {
    execFile(exe, ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -LiteralPath $env:SPS_FILE'],
      { env: { ...process.env, SPS_FILE: target }, windowsHide: true, timeout: 15_000 }, (error) => {
        // Without the file itself, at least its location can be pasted.
        if (error) clipboard.writeText(target);
        resolve();
      });
  });
}

const desktop: Desktop = {
  version: app.getVersion(),
  async chooseFiles(title, extensions, multiple) {
    const r = await dialog.showOpenDialog(win!, {
      title, properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'], filters: [{ name: 'Files', extensions }],
    });
    return r.canceled ? [] : r.filePaths;
  },
  async chooseFolder(title, start) {
    const r = await dialog.showOpenDialog(win!, { title, defaultPath: start || undefined, properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0] ?? null;
  },
  async chooseSave(title, suggested, extension) {
    fs.mkdirSync(path.dirname(suggested), { recursive: true });
    const r = await dialog.showSaveDialog(win!, { title, defaultPath: suggested, filters: [{ name: extension.toUpperCase(), extensions: [extension] }] });
    if (r.canceled || !r.filePath) return null;
    return r.filePath.toLowerCase().endsWith(`.${extension}`) ? r.filePath : `${r.filePath}.${extension}`;
  },
  async openPath(target) {
    if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: true });
    const problem = await shell.openPath(target);
    if (problem) throw new AppError(`Windows could not open this file. Is there a program installed for ${path.extname(target) || 'it'} files?`);
  },
  reveal: (target) => shell.showItemInFolder(target),
  async openUrl(url) {
    if (!/^(https:\/\/wa\.me\/|mailto:)/.test(url) && url !== EWAY_PORTAL) throw new AppError('This link is not allowed.');
    await shell.openExternal(url);
  },
  copyFile: copyFileToClipboard,
  setDirty: (value) => { dirty = value; },
  progress: (data) => {
    win?.webContents.send('progress', data);
    win?.setProgressBar(data.done >= data.total ? -1 : data.done / Math.max(1, data.total));
  },
};

/* ------------------------------ Calls from the screens ------------------------------ */

type Reply = { ok: true; value: unknown } | { ok: false; message: string; field?: string };

function installApi(): void {
  const api = createApi(companies, printer, desktop) as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>;
  const methods = new Map<string, (...args: unknown[]) => unknown>();
  for (const [group, members] of Object.entries(api)) for (const [name, fn] of Object.entries(members)) methods.set(`${group}.${name}`, fn);

  ipcMain.handle('api', async (event, method: string, args: unknown[]): Promise<Reply> => {
    if (!event.senderFrame?.url.startsWith(`${SCHEME}://app/`)) return { ok: false, message: 'Not allowed.' };
    const fn = methods.get(method);
    if (!fn) return { ok: false, message: `Unknown action: ${method}` };
    try {
      return { ok: true, value: await fn(...(Array.isArray(args) ? args : [])) };
    } catch (e) {
      const known = e instanceof AppError ? e : friendlyFileError(e, '');
      if (known instanceof AppError) return { ok: false, message: known.message, field: known.field };
      logError(method, e);
      return { ok: false, message: `Something went wrong, and nothing was changed. Details: ${e instanceof Error ? e.message : String(e)}` };
    }
  });
}

/* ------------------------------ Window ------------------------------ */

/** Saves a last backup and closes the books. Safe to call more than once. */
function closeBooks(): void {
  quitting = true;
  try {
    companies?.shutdown();
  } catch (e) {
    logError('shutdown', e);
  }
}

/** Makes everything bigger (1), smaller (-1) or back to normal (0). */
function zoom(step: -1 | 0 | 1): void {
  const contents = win?.webContents;
  if (contents) contents.setZoomLevel(step === 0 ? 0 : Math.max(-1.5, Math.min(3, contents.getZoomLevel() + step * 0.5)));
}

function createWindow(): void {
  const last = readWindowState(windowFile());
  win = new BrowserWindow({
    title: APP_NAME, width: 1366, height: 820, ...last?.bounds, minWidth: 1040, minHeight: 640, show: false, backgroundColor: '#f4f5f9',
    icon: path.join(__dirname, '..', 'icon.png'),
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#111735', symbolColor: '#ffffff', height: 46 },
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false,
    },
  });
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (e, url) => { if (!url.startsWith(`${SCHEME}://app/`)) e.preventDefault(); });
  contents.on('render-process-gone', (_e, details) => {
    logError('window', details.reason);
    if (!quitting && details.reason !== 'clean-exit') { dirty = false; win?.reload(); }
  });
  contents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (!app.isPackaged && input.key === 'F12') contents.toggleDevTools();
    if (!input.control || input.alt || input.meta) return;
    const step = input.key === '=' || input.key === '+' ? 1 : input.key === '-' ? -1 : input.key === '0' ? 0 : null;
    if (step === null) return;
    e.preventDefault();
    zoom(step);
  });
  contents.on('zoom-changed', (_e, direction) => zoom(direction === 'in' ? 1 : -1));
  win.once('ready-to-show', () => {
    // The first start fills the screen. After that the window opens the way it was left.
    if (last ? last.maximized : !testData) win?.maximize();
    win?.show();
  });
  // Windows is shutting down or restarting: unsaved work can stop it, and the books are closed properly.
  win.on('query-session-end', (e) => { if (dirty) e.preventDefault(); });
  win.on('session-end', closeBooks);
  win.on('close', (e) => {
    if (win) saveWindowState(windowFile(), win);
    if (!dirty || quitting) return;
    const choice = dialog.showMessageBoxSync(win!, {
      type: 'warning', title: APP_NAME, message: 'You have changes that are not saved.', detail: 'If you close now, those changes will be lost.',
      buttons: ['Go back and save', 'Close without saving'], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (choice === 0) e.preventDefault();
    else quitting = true;
  });
  win.on('closed', () => { win = null; });
  void win.loadURL(`${SCHEME}://app/index.html`);
}

/** Opens the books. If they are damaged, offers to restore a backup instead of just failing. */
async function openBooks(): Promise<boolean> {
  companies = new Companies(app.getPath('userData'), path.join(testDocs ? path.resolve(testDocs) : app.getPath('documents'), APP_NAME));
  try {
    companies.start();
    return true;
  } catch (e) {
    logError('start', e);
    for (;;) {
      const { response } = await dialog.showMessageBox({
        type: 'error', title: APP_NAME, message: 'The books could not be opened.',
        detail: `${e instanceof Error ? e.message : String(e)}\n\nYour backups are safe. Choose "Restore a backup" and pick the newest file from Documents\\${APP_NAME}\\<company>\\Backups. The damaged file is kept, not deleted.`,
        buttons: ['Restore a backup', 'Quit'], defaultId: 0, cancelId: 1, noLink: true,
      });
      if (response === 1) return false;
      const chosen = await dialog.showOpenDialog({ title: 'Choose a backup', properties: ['openFile'], defaultPath: app.getPath('documents'), filters: [{ name: 'Backups', extensions: ['sqlite', 'zip'] }] });
      if (chosen.canceled) continue;
      try {
        await companies.rescue(chosen.filePaths[0]);
        return true;
      } catch (problem) {
        logError('rescue', problem);
        dialog.showErrorBox(APP_NAME, problem instanceof Error ? problem.message : String(problem));
      }
    }
  }
}

process.on('uncaughtException', (e) => logError('uncaught', e));
process.on('unhandledRejection', (e) => logError('unhandled', e));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });

  void app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    nativeTheme.themeSource = 'light';
    // The screens never need the camera, microphone, location or anything similar.
    electronSession.defaultSession.setPermissionRequestHandler((_wc, _permission, done) => done(false));
    installProtocol({
      rendererDir: path.join(__dirname, '..', 'renderer'),
      attachment: (id) => (companies.session ? attachmentFile(companies.session.db, companies.session.filesDir, id) : null),
    });
    if (!(await openBooks())) {
      quitting = true;
      app.quit();
      return;
    }
    installApi();
    createWindow();

    const backup = () => {
      try {
        if (companies.session && !companies.session.demo) {
          for (const p of autoBackup(companies.place).problems) logError('backup', p);
        }
      } catch (e) {
        logError('backup', e);
      }
    };
    setTimeout(backup, 5_000);
    setInterval(backup, 60 * 60 * 1000);
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', closeBooks);
}
