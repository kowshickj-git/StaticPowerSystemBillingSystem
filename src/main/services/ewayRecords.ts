import { EMPTY_EWAY, type EwayDetails, type EwayRecord } from '@shared/eway';
import type { Db, Row } from '../db';

/** Reading and writing one e-Way bill row. The rules are in eway.ts. */
export function toEway(r: Row): EwayRecord {
  return {
    details: r.details ? (JSON.parse(r.details) as EwayDetails) : null, fileAt: r.fileAt, file: r.file, stamp: r.stamp,
    number: r.number, madeOn: r.madeOn, validTo: r.validTo, skip: r.skip,
  };
}

export function readEway(db: Db, voucherId: number): EwayRecord | null {
  const r = db.get('SELECT * FROM ewayBills WHERE voucherId = ?', voucherId);
  return r ? toEway(r) : null;
}

export function writeEway(db: Db, voucherId: number, patch: Partial<EwayRecord>): EwayRecord {
  const next: EwayRecord = { ...EMPTY_EWAY, ...readEway(db, voucherId), ...patch };
  db.run('DELETE FROM ewayBills WHERE voucherId = ?', voucherId);
  db.insert('ewayBills', {
    voucherId, details: next.details ? JSON.stringify(next.details) : '', fileAt: next.fileAt, file: next.file, stamp: next.stamp,
    number: next.number, madeOn: next.madeOn, validTo: next.validTo, skip: next.skip, updatedAt: new Date().toISOString(),
  });
  return next;
}
