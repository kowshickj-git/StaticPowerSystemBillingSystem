import type { AuditEntry } from '@shared/types';
import type { Db } from '../db';

export type Change = { field: string; before: string; after: string };

const asText = (v: unknown): string =>
  v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : typeof v === 'object' ? JSON.stringify(v) : String(v);

/** Field-by-field differences between two records. */
export function diff(before: object, after: object): Change[] {
  const a = before as Record<string, unknown>;
  const b = after as Record<string, unknown>;
  const out: Change[] = [];
  for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = asText(a[field]);
    const y = asText(b[field]);
    if (x !== y) out.push({ field, before: x, after: y });
  }
  return out;
}

export function audit(db: Db, action: string, entity: string, entityId: number | null, label: string, changes: Change[] = []): void {
  db.insert('auditLog', { at: new Date().toISOString(), action, entity, entityId, label, changes: JSON.stringify(changes) });
}

export function listAudit(db: Db, filter: { entity?: string; entityId?: number; search?: string; from?: string; to?: string; limit?: number }): AuditEntry[] {
  const where: string[] = [];
  const params: Record<string, string | number> = {};
  if (filter.entity) { where.push('entity = :entity'); params.entity = filter.entity; }
  if (filter.entityId) { where.push('entityId = :entityId'); params.entityId = filter.entityId; }
  if (filter.search) { where.push("(label LIKE :search OR entity LIKE :search OR action LIKE :search)"); params.search = `%${filter.search}%`; }
  // Times are stored in UTC; compare them as local calendar dates.
  if (filter.from) { where.push("date(at, 'localtime') >= :from"); params.from = filter.from; }
  if (filter.to) { where.push("date(at, 'localtime') <= :to"); params.to = filter.to; }
  const sql = `SELECT * FROM auditLog ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ${Math.min(filter.limit ?? 300, 20000)}`;
  const rows = Object.keys(params).length ? db.all(sql, params) : db.all(sql);
  return rows.map((r) => ({ ...r, changes: JSON.parse(r.changes) }) as AuditEntry);
}
