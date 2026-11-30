import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { safeName } from '@shared/filenames';
import type { Attachment } from '@shared/types';
import { VOUCHERS } from '@shared/vouchers';
import { AppError, type Db, type Row } from '../db';
import { audit } from './audit';
import { getPrefs } from './settings';
import { assertUnlocked } from './vouchers';

const TYPES: Record<string, string> = {
  '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp',
  '.tif': 'image/tiff', '.tiff': 'image/tiff', '.heic': 'image/heic', '.xlsx': 'application/octet-stream', '.xls': 'application/octet-stream',
  '.csv': 'text/plain', '.txt': 'text/plain', '.docx': 'application/octet-stream', '.doc': 'application/octet-stream', '.eml': 'text/plain', '.zip': 'application/zip',
};
export const ATTACHMENT_EXTENSIONS = Object.keys(TYPES).map((e) => e.slice(1));
const MAX_BYTES = 30 * 1024 * 1024;

/** Copies bills into the company's own folder, so moving or deleting the original does not matter. */
export function addAttachments(db: Db, filesDir: string, voucherId: number, sources: string[]): Attachment[] {
  const v = db.get('SELECT * FROM vouchers WHERE id = ?', voucherId);
  if (!v) throw new AppError('Save this entry before attaching files.');
  fs.mkdirSync(filesDir, { recursive: true });
  const copied: string[] = [];
  try {
    return db.tx(() => sources.map((source) => {
      const ext = path.extname(source).toLowerCase();
      const name = path.basename(source);
      if (!TYPES[ext]) throw new AppError(`"${name}" cannot be attached. Please use a PDF, picture, Excel, Word or ZIP file.`);
      const stat = fs.statSync(source, { throwIfNoEntry: false });
      if (!stat?.isFile()) throw new AppError(`"${name}" could not be found.`);
      if (stat.size > MAX_BYTES) throw new AppError(`"${name}" is larger than 30 MB.`);
      const stored = `${randomUUID()}${ext}`;
      const target = path.join(filesDir, stored);
      fs.copyFileSync(source, target);
      copied.push(target);
      const addedAt = new Date().toISOString();
      const id = db.insert('attachments', { voucherId, name, stored, mime: TYPES[ext], size: stat.size, addedAt });
      audit(db, 'edited', 'voucher', voucherId, label(v), [{ field: 'Attached file', before: '', after: name }]);
      return { id, voucherId, name, mime: TYPES[ext], size: stat.size, addedAt };
    }));
  } catch (e) {
    for (const f of copied) fs.rmSync(f, { force: true });
    throw e;
  }
}
const label = (v: Row): string => `${VOUCHERS[v.type as keyof typeof VOUCHERS].label} ${v.number}`;

export function attachmentFile(db: Db, filesDir: string, id: number): { file: string; mime: string; name: string } | null {
  const a = db.get('SELECT * FROM attachments WHERE id = ?', id);
  if (!a) return null;
  const file = path.join(filesDir, path.basename(a.stored));
  return fs.existsSync(file) ? { file, mime: a.mime, name: a.name } : null;
}

export function removeAttachment(db: Db, filesDir: string, id: number): void {
  const a = db.get('SELECT * FROM attachments WHERE id = ?', id);
  if (!a) return;
  db.tx(() => {
    const v = db.get('SELECT * FROM vouchers WHERE id = ?', a.voucherId)!;
    assertUnlocked(getPrefs(db), v.date);
    db.run('DELETE FROM attachments WHERE id = ?', id);
    audit(db, 'edited', 'voucher', v.id, label(v), [{ field: 'Attached file', before: a.name, after: '' }]);
  });
  removeStored(filesDir, [a.stored]);
}
export function removeStored(filesDir: string, stored: string[]): void {
  for (const s of stored) fs.rmSync(path.join(filesDir, path.basename(s)), { force: true });
}

/* ------------------------------ Saving exported files ------------------------------ */

/** A path that does not exist yet: "name.pdf", then "name (2).pdf". Exports never overwrite a file. */
export function freePath(dir: string, base: string, ext: string): string {
  fs.mkdirSync(dir, { recursive: true });
  // Windows paths stop working beyond about 260 characters.
  const room = Math.max(20, 240 - dir.length - ext.length - 8);
  const name = safeName(base, Math.min(120, room));
  for (let n = 1; ; n++) {
    const file = path.join(dir, `${name}${n > 1 ? ` (${n})` : ''}${ext}`);
    if (!fs.existsSync(file)) return file;
  }
}

/** Writes to a temporary file first, so a crash or full disk never leaves half a file behind. */
export function writeSafely(file: string, data: Buffer | string): void {
  const temp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temp, data);
    fs.renameSync(temp, file);
  } catch (e) {
    fs.rmSync(temp, { force: true });
    throw friendlyFileError(e, file);
  }
}

export function friendlyFileError(e: unknown, file: string): Error {
  const code = (e as NodeJS.ErrnoException)?.code;
  file = file || ((e as NodeJS.ErrnoException)?.path ?? '');
  const name = path.basename(file);
  if (code === 'EBUSY' || code === 'EPERM') return new AppError(`"${name}" is open in another program. Close it and try again.`);
  if (code === 'EACCES') return new AppError(`Windows did not allow saving to ${path.dirname(file)}. Please choose another folder.`);
  if (code === 'ENOSPC') return new AppError('The disk is full, so the file could not be saved.');
  if (code === 'ENOENT') return new AppError(`The folder ${path.dirname(file)} could not be found. If it is on a pen drive, plug it in and try again.`);
  return e instanceof Error ? e : new Error(String(e));
}
