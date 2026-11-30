import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { safeName } from '@shared/filenames';
import type { Company, CompanyInfo } from '@shared/types';
import { AppError, Db } from './db';
import { migrate, SCHEMA_VERSION, schemaVersion } from './schema';
import { autoBackup, prepareRestore, safetyCopy, type BackupPlace } from './services/backup';
import { loadDemo } from './services/demo';
import { writeSafely } from './services/files';
import { initBooks } from './services/seed';
import { getCompany, getPrefs, savePrefs, writeSetting } from './services/settings';

/** The open company. Every company keeps its books, bills and settings in its own folder. */
export interface Session {
  id: string;
  demo: boolean;
  db: Db;
  dir: string;
  filesDir: string;
  /** Where exports go by default: Documents\Static Power System Billing Software\<company>. */
  outDir: string;
}

interface Entry { id: string; name: string; demo: boolean; createdAt: string }
interface Registry { current: string; companies: Entry[] }

const ID = /^[a-z0-9-]{4,40}$/;

export class Companies {
  session!: Session;
  private registry: Registry;

  constructor(private readonly root: string, private readonly docs: string) {
    fs.mkdirSync(this.companiesDir, { recursive: true });
    this.registry = this.readRegistry();
  }

  private get companiesDir(): string { return path.join(this.root, 'companies'); }
  private get registryFile(): string { return path.join(this.root, 'companies.json'); }
  private dirOf(id: string): string {
    if (!ID.test(id)) throw new AppError('This company could not be found.');
    return path.join(this.companiesDir, id);
  }
  private booksOf(id: string): string { return path.join(this.dirOf(id), 'books.sqlite'); }

  /** If the list file is lost or damaged, it is rebuilt from the company folders, so no books can go missing. */
  private readRegistry(): Registry {
    let saved: Registry | null = null;
    try {
      saved = JSON.parse(fs.readFileSync(this.registryFile, 'utf8')) as Registry;
      if (!Array.isArray(saved.companies)) saved = null;
    } catch { /* first start, or a damaged file */ }
    const known = new Map((saved?.companies ?? []).filter((c) => c && ID.test(c.id)).map((c) => [c.id, c]));
    const companies: Entry[] = [];
    for (const id of fs.readdirSync(this.companiesDir)) {
      if (!ID.test(id) || !fs.existsSync(this.booksOf(id))) continue;
      let entry = known.get(id);
      if (!entry) {
        let name = 'Recovered company';
        try {
          const db = new Db(this.booksOf(id));
          name = getCompany(db).name || name;
          db.close();
        } catch { /* still listed, so a backup can be restored into it */ }
        entry = { id, name, demo: id.startsWith('demo-'), createdAt: new Date().toISOString() };
      }
      companies.push(entry);
    }
    companies.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const current = companies.some((c) => c.id === saved?.current) ? saved!.current : companies[0]?.id ?? '';
    return { current, companies };
  }
  private saveRegistry(): void {
    writeSafely(this.registryFile, JSON.stringify(this.registry, null, 2));
  }

  /** Opens the last company used. Null on a new computer, where the Welcome page sets up the first one. */
  start(): Session | null {
    return this.registry.companies.length ? this.open(this.registry.current) : null;
  }

  private add(id: string, name: string, demo: boolean): Entry {
    if (fs.existsSync(this.booksOf(id))) id = `${id.slice(0, 30)}-${randomUUID().slice(0, 6)}`;
    fs.mkdirSync(path.join(this.dirOf(id), 'files'), { recursive: true });
    const entry: Entry = { id, name, demo, createdAt: new Date().toISOString() };
    this.registry.companies.push(entry);
    return entry;
  }

  open(id: string): Session {
    const entry = this.registry.companies.find((c) => c.id === id);
    if (!entry || !fs.existsSync(this.booksOf(id))) throw new AppError('This company could not be found.');
    const dir = this.dirOf(id);
    const db = new Db(this.booksOf(id));
    try {
      const problem = db.integrityProblem();
      if (problem) throw new Error(`The books of ${entry.name} are damaged (${problem}). Please restore a backup.`);
      const version = schemaVersion(db);
      const session: Session = { id, demo: entry.demo, db, dir, filesDir: path.join(dir, 'files'), outDir: path.join(this.docs, safeName(entry.name, 60)) };
      if (version > 0 && version < SCHEMA_VERSION) safetyCopy(this.placeFor(session), 'before update');
      migrate(db);
      this.close();
      this.session = session;
    } catch (e) {
      db.close();
      throw e;
    }
    if (this.registry.current !== id) {
      this.registry.current = id;
      this.saveRegistry();
    }
    this.syncName();
    return this.session;
  }

  placeFor(s: Session): BackupPlace {
    return { db: s.db, filesDir: s.filesDir, defaultFolder: path.join(s.outDir, 'Backups') };
  }
  get place(): BackupPlace { return this.placeFor(this.session); }

  /** Keeps the company list in step with the name in Settings. */
  syncName(): void {
    const name = getCompany(this.session.db).name;
    const entry = this.registry.companies.find((c) => c.id === this.session.id)!;
    if (name && entry.name !== name) {
      entry.name = name;
      this.saveRegistry();
    }
  }

  list(): CompanyInfo[] {
    return this.registry.companies.map((c) => ({ ...c, current: c.id === this.session?.id }));
  }

  create(company: Partial<Company> & { name: string }): Session {
    const name = company.name.replace(/\s+/g, ' ').trim();
    if (!name) throw new AppError('Enter the company name.', 'name');
    if (this.registry.companies.some((c) => c.name.toLowerCase() === name.toLowerCase())) throw new AppError(`"${name}" already exists.`, 'name');
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
    const entry = this.add(slug.length >= 4 && !slug.startsWith('demo-') ? slug : `company-${randomUUID().slice(0, 6)}`, name, false);
    return this.fill(entry, (db) => initBooks(db, { ...company, name }));
  }

  /** A separate company filled with made-up data, for trying things out. */
  createDemo(): Session {
    const existing = this.registry.companies.find((c) => c.demo);
    if (existing) return this.open(existing.id);
    return this.fill(this.add(`demo-${randomUUID().slice(0, 6)}`, 'DEMO POWER SYSTEMS', true), loadDemo);
  }

  private fill(entry: Entry, work: (db: Db) => void): Session {
    const db = new Db(this.booksOf(entry.id));
    try {
      work(db);
      db.close();
    } catch (e) {
      db.close();
      this.discard(entry);
      throw e;
    }
    this.saveRegistry();
    return this.open(entry.id);
  }

  /** Takes back a company whose set-up did not finish. */
  private discard(entry: Entry): void {
    this.registry.companies = this.registry.companies.filter((c) => c.id !== entry.id);
    fs.rmSync(this.dirOf(entry.id), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  /** Sets up the first company from a backup, when moving to a new computer. */
  async createFromBackup(source: string): Promise<Session> {
    const entry = this.add(`company-${randomUUID().slice(0, 6)}`, 'Restored company', false);
    const dir = this.dirOf(entry.id);
    try {
      const ready = await prepareRestore(source, path.join(dir, 'restore'));
      fs.renameSync(ready.books, this.booksOf(entry.id));
      for (const f of fs.readdirSync(ready.files)) fs.renameSync(path.join(ready.files, f), path.join(dir, 'files', f));
      fs.rmSync(path.join(dir, 'restore'), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      const db = new Db(this.booksOf(entry.id));
      try {
        migrate(db);
        entry.name = getCompany(db).name || entry.name;
        // Folders that only existed on the old computer go back to the usual ones.
        const prefs = getPrefs(db);
        const missing = (['exportFolder', 'backupFolder', 'backupFolder2'] as const).filter((k) => prefs[k] && !fs.existsSync(prefs[k]));
        if (missing.length) savePrefs(db, Object.fromEntries(missing.map((k) => [k, ''])));
        writeSetting(db, 'lastBackup', { mark: 'restored', at: new Date().toISOString() });
      } finally {
        db.close();
      }
    } catch (e) {
      this.discard(entry);
      throw e;
    }
    this.saveRegistry();
    return this.open(entry.id);
  }

  /** Removes a company. Real books are moved to a "Removed companies" folder, never erased. */
  remove(id: string): string | null {
    const entry = this.registry.companies.find((c) => c.id === id);
    if (!entry) return null;
    if (this.registry.companies.length === 1) throw new AppError('This is your only company. Create another one first.');
    if (this.session.id === id) this.open(this.registry.companies.find((c) => c.id !== id)!.id);
    const dir = this.dirOf(id);
    let kept: string | null = null;
    if (entry.demo) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    else {
      kept = path.join(this.root, 'Removed companies', `${safeName(entry.name, 60)} ${Date.now()}`);
      fs.mkdirSync(path.dirname(kept), { recursive: true });
      fs.renameSync(dir, kept);
    }
    this.registry.companies = this.registry.companies.filter((c) => c.id !== id);
    this.saveRegistry();
    return kept;
  }

  /** Replaces the open company's books with a backup, after keeping a copy of the current ones. */
  async restore(source: string): Promise<string> {
    const { id, dir, filesDir } = this.session;
    const work = path.join(dir, 'restore');
    const ready = await prepareRestore(source, work);
    const kept = safetyCopy(this.place, 'before restore');
    const books = this.booksOf(id);
    const old = `${books}.old`;
    this.close();
    try {
      fs.rmSync(old, { force: true });
      fs.renameSync(books, old);
      for (const tail of ['-wal', '-shm']) fs.rmSync(books + tail, { force: true });
      fs.renameSync(ready.books, books);
      // Bills are only ever added, so nothing attached today is lost.
      fs.mkdirSync(filesDir, { recursive: true });
      for (const f of fs.readdirSync(ready.files)) {
        if (!fs.existsSync(path.join(filesDir, f))) fs.renameSync(path.join(ready.files, f), path.join(filesDir, f));
      }
      this.open(id);
      fs.rmSync(old, { force: true });
    } catch (e) {
      // Put the original books back exactly as they were.
      if (fs.existsSync(old)) {
        try { this.close(); } catch { /* not open */ }
        for (const tail of ['', '-wal', '-shm']) fs.rmSync(books + tail, { force: true });
        fs.renameSync(old, books);
      }
      this.open(id);
      throw e;
    } finally {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
    writeSetting(this.session.db, 'lastBackup', { mark: 'restored', at: new Date().toISOString() });
    return kept;
  }

  /** Used when the books cannot be opened at all. The damaged file is set aside, never deleted. */
  async rescue(source: string): Promise<Session> {
    const id = this.registry.current;
    const dir = this.dirOf(id);
    const work = path.join(dir, 'restore');
    const ready = await prepareRestore(source, work);
    const books = this.booksOf(id);
    const aside = `${books}.damaged-${Date.now()}`;
    for (const tail of ['', '-wal', '-shm']) if (fs.existsSync(books + tail)) fs.renameSync(books + tail, aside + tail);
    fs.renameSync(ready.books, books);
    const files = path.join(dir, 'files');
    fs.mkdirSync(files, { recursive: true });
    for (const f of fs.readdirSync(ready.files)) if (!fs.existsSync(path.join(files, f))) fs.renameSync(path.join(ready.files, f), path.join(files, f));
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    return this.open(id);
  }

  close(): void {
    const s = this.session as Session | undefined;
    if (!s) return;
    (this as { session?: Session }).session = undefined;
    s.db.close();
  }

  /** Backs up and closes, when the app quits. */
  shutdown(): void {
    if (!this.session) return;
    if (!this.session.demo) {
      try { autoBackup(this.place); } catch { /* never stop the app from closing */ }
    }
    this.close();
  }
}
