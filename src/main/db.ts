import { DatabaseSync, type StatementSync } from 'node:sqlite';

/** A problem the person can fix. Its message is shown as-is in the app. */
export class AppError extends Error {
  constructor(message: string, readonly field?: string) {
    super(message);
    this.name = 'AppError';
  }
}

type Value = string | number | null | undefined | boolean;
type Params = Value[] | [Record<string, Value>];
export type Row = Record<string, any>;

/** Thin wrapper over the built-in SQLite driver: cached statements and nested transactions. */
export class Db {
  private readonly raw: DatabaseSync;
  private readonly cache = new Map<string, StatementSync>();
  private depth = 0;

  constructor(readonly file: string) {
    this.raw = new DatabaseSync(file);
    try {
      // FULL: a saved entry survives a power cut the instant it is saved.
      this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 4000;');
    } catch (e) {
      // Not a database: let go of the file, or Windows keeps it locked.
      this.raw.close();
      throw e;
    }
  }

  private stmt(sql: string): StatementSync {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.raw.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }

  all<T = Row>(sql: string, ...params: Params): T[] {
    return this.stmt(sql).all(...(bind(params) as any)) as T[];
  }
  get<T = Row>(sql: string, ...params: Params): T | undefined {
    return this.stmt(sql).get(...(bind(params) as any)) as T | undefined;
  }
  /** First column of the first row. */
  value<T = number>(sql: string, ...params: Params): T {
    const row = this.get(sql, ...params);
    return (row ? Object.values(row)[0] : null) as T;
  }
  run(sql: string, ...params: Params): { changes: number; id: number } {
    const r = this.stmt(sql).run(...(bind(params) as any));
    return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
  }
  exec(sql: string): void {
    this.raw.exec(sql);
  }

  insert(table: string, values: Record<string, Value>): number {
    const keys = Object.keys(values);
    return this.run(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((k) => `:${k}`).join(', ')})`, values).id;
  }
  update(table: string, id: number, values: Record<string, Value>): void {
    const keys = Object.keys(values);
    this.run(`UPDATE ${table} SET ${keys.map((k) => `${k} = :${k}`).join(', ')} WHERE id = :id`, { ...values, id });
  }

  /** All or nothing: if anything inside fails, every change inside is undone. */
  tx<T>(work: () => T): T {
    const level = this.depth;
    const name = `sp${level}`;
    const rollback = level === 0 ? 'ROLLBACK' : `ROLLBACK TO ${name}; RELEASE ${name}`;
    this.exec(level === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${name}`);
    this.depth = level + 1;
    try {
      const result = work();
      this.exec(level === 0 ? 'COMMIT' : `RELEASE ${name}`);
      return result;
    } catch (e) {
      try { this.exec(rollback); } catch { /* SQLite already rolled back, e.g. disk full */ }
      throw e;
    } finally {
      this.depth = level;
    }
  }

  /** Writes a complete, consistent copy of the database, even while it is in use. */
  snapshot(target: string): void {
    this.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  }

  integrityProblem(): string | null {
    const r = this.value<string>('PRAGMA quick_check(1)');
    return r === 'ok' ? null : r;
  }

  close(): void {
    this.cache.clear();
    try { this.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* closing anyway */ }
    this.raw.close();
  }
}

function bind(params: Params): unknown[] {
  const fix = (v: Value) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
  if (params.length === 1 && params[0] !== null && typeof params[0] === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(params[0])) out[k] = fix(v);
    return [out];
  }
  return (params as Value[]).map(fix);
}

export const isUniqueError = (e: unknown): boolean => e instanceof Error && /UNIQUE constraint failed/.test(e.message);
