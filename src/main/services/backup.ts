import fs from 'node:fs';
import path from 'node:path';
import type { BackupInfo } from '@shared/types';
import { AppError, Db } from '../db';
import { zipLib } from '../libs';
import { SCHEMA_VERSION, schemaVersion } from '../schema';
import { friendlyFileError, writeSafely } from './files';
import { getPrefs, readSetting, writeSetting } from './settings';

/**
 * Automatic backups: a full copy of the books whenever the app starts or closes with
 * new changes, keeping the newest ones. Attached bills never change once added, so each
 * one is copied only once.
 * Full backups: one ZIP with everything, to keep elsewhere or move to a new computer.
 */

const pad = (n: number) => String(n).padStart(2, '0');
export function stampNow(d = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}
const AUTO = /^books-(\d{4}-\d{2}-\d{2} \d{6})( [\w -]+)?\.sqlite$/;

export interface BackupPlace { db: Db; filesDir: string; defaultFolder: string }

export const backupFolders = (p: BackupPlace): string[] => {
  const prefs = getPrefs(p.db);
  return [prefs.backupFolder || p.defaultFolder, prefs.backupFolder2].filter(Boolean);
};

function copyFiles(from: string, to: string): void {
  if (!fs.existsSync(from)) return;
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    const target = path.join(to, name);
    const source = path.join(from, name);
    if (!fs.statSync(source).isFile()) continue;
    const existing = fs.statSync(target, { throwIfNoEntry: false });
    if (existing && existing.size === fs.statSync(source).size) continue;
    fs.copyFileSync(source, `${target}.tmp`);
    fs.renameSync(`${target}.tmp`, target);
  }
}

function snapshotTo(p: BackupPlace, folder: string, note = ''): string {
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `books-${stampNow()}${note ? ` ${note}` : ''}.sqlite`);
  const temp = `${file}.tmp`;
  fs.rmSync(temp, { force: true });
  p.db.snapshot(temp);
  fs.renameSync(temp, file);
  copyFiles(p.filesDir, path.join(folder, 'files'));
  return file;
}

/** Marks the point up to which changes have been backed up. */
const changeMark = (db: Db): string =>
  `${db.value('SELECT COUNT(*) FROM auditLog')}|${db.value("SELECT COALESCE(MAX(updatedAt), '') FROM vouchers")}|${db.value('SELECT COUNT(*) FROM attachments')}|${db.value('SELECT COUNT(*) FROM entries WHERE clearedOn IS NOT NULL')}`;

export interface AutoBackupResult { done: boolean; files: string[]; problems: string[] }

export function autoBackup(p: BackupPlace, force = false): AutoBackupResult {
  const result: AutoBackupResult = { done: false, files: [], problems: [] };
  const last = readSetting<{ mark: string; at: string }>(p.db, 'lastBackup');
  const mark = changeMark(p.db);
  const folders = backupFolders(p);
  if (!force && last?.mark === mark && listBackups(p).some((b) => b.kind === 'auto')) return result;
  const keep = getPrefs(p.db).backupKeep;
  for (const folder of folders) {
    try {
      result.files.push(snapshotTo(p, folder));
      // Copies made before a restore or upgrade are kept on top of this number.
      const old = fs.readdirSync(folder).filter((f) => AUTO.exec(f) && !AUTO.exec(f)![2]).sort().reverse().slice(keep);
      for (const f of old) fs.rmSync(path.join(folder, f), { force: true });
    } catch (e) {
      result.problems.push(`${folder}: ${friendlyFileError(e, folder).message}`);
    }
  }
  if (result.files.length) {
    result.done = true;
    writeSetting(p.db, 'lastBackup', { mark, at: new Date().toISOString() });
  }
  return result;
}
export const lastBackupAt = (db: Db): string | null => readSetting<{ at: string }>(db, 'lastBackup')?.at ?? null;

export function listBackups(p: BackupPlace): BackupInfo[] {
  const out: BackupInfo[] = [];
  for (const folder of backupFolders(p)) {
    if (!fs.existsSync(folder)) continue;
    for (const name of fs.readdirSync(folder)) {
      const auto = AUTO.test(name);
      if (!auto && !/\.zip$/i.test(name)) continue;
      const file = path.join(folder, name);
      const stat = fs.statSync(file);
      out.push({ file, name, size: stat.size, at: stat.mtime.toISOString(), kind: auto ? 'auto' : 'full' });
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

export async function fullBackup(p: BackupPlace, target: string): Promise<void> {
  const temp = `${target}.books.tmp`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.rmSync(temp, { force: true });
    p.db.snapshot(temp);
    const zip = new (zipLib())();
    zip.file('books.sqlite', fs.readFileSync(temp));
    zip.file('manifest.json', JSON.stringify({ app: 'Static Power System Billing Software', schema: SCHEMA_VERSION, at: new Date().toISOString() }, null, 2));
    if (fs.existsSync(p.filesDir)) {
      for (const name of fs.readdirSync(p.filesDir)) {
        // Photos and PDFs are already compressed; storing them as they are is much faster.
        zip.file(`files/${name}`, fs.readFileSync(path.join(p.filesDir, name)), { compression: 'STORE' });
      }
    }
    writeSafely(target, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } }));
  } catch (e) {
    throw friendlyFileError(e, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/**
 * Checks a backup and puts it next to the live books, ready to swap in. Nothing live is
 * touched until every check has passed.
 */
export async function prepareRestore(source: string, workDir: string): Promise<{ books: string; files: string }> {
  fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  fs.mkdirSync(path.join(workDir, 'files'), { recursive: true });
  const books = path.join(workDir, 'books.sqlite');
  const files = path.join(workDir, 'files');
  const bad = (why: string) => new AppError(`This file cannot be restored: ${why}`);
  try {
    if (/\.zip$/i.test(source)) {
      const zip = await zipLib().loadAsync(fs.readFileSync(source)).catch(() => { throw bad('the ZIP file is damaged.'); });
      const entry = zip.file('books.sqlite');
      if (!entry) throw bad('it is not a backup made by this software.');
      fs.writeFileSync(books, await entry.async('nodebuffer'));
      for (const f of Object.values(zip.files)) {
        // Only plain files directly inside files/. This also blocks paths that try to escape the folder.
        const m = /^files\/([\w-]+\.\w+)$/.exec(f.name);
        if (m && !f.dir) fs.writeFileSync(path.join(files, m[1]), await f.async('nodebuffer'));
      }
    } else {
      fs.copyFileSync(source, books);
      copyFiles(path.join(path.dirname(source), 'files'), files);
    }
    let check: Db | null = null;
    try {
      check = new Db(books);
      const version = schemaVersion(check);
      if (version < 1) throw bad('it does not contain any books.');
      if (version > SCHEMA_VERSION) throw bad('it was made by a newer version of the software. Please update first.');
      if (check.integrityProblem()) throw bad('the file is damaged. Please try an older backup.');
      check.get('SELECT COUNT(*) FROM vouchers');
    } catch (e) {
      throw e instanceof AppError ? e : bad('it is not a backup made by this software, or it is damaged.');
    } finally {
      check?.close();
    }
    return { books, files };
  } catch (e) {
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    throw e;
  }
}

/** Keeps a copy of the current books before anything replaces them. */
export function safetyCopy(p: BackupPlace, note: string): string {
  try {
    return snapshotTo(p, backupFolders(p)[0], note);
  } catch {
    return snapshotTo(p, p.defaultFolder, note);
  }
}
