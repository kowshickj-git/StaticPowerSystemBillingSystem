import fs from 'node:fs';
import path from 'node:path';
import { addDays, formatDate, fyOf, isISODate, today, type ISODate } from '@shared/dates';
import {
  cleanDocNo, cleanEwayNumber, cleanVehicle, EMPTY_EWAY, EWAY_DOCS, EWAY_MODES, EWAY_REASONS, ewayBill, ewayDraft, ewayFile, ewayNeed, ewayLimits, ewayNumberProblem,
  ewayNumberText, ewayProblems, ewayStamp, ewayState, needFor, type EwayDetails, type EwayNeed, type EwayPlace, type EwayRecord, type EwayState,
} from '@shared/eway';
import { safeName } from '@shared/filenames';
import { cleanGstin, stateName } from '@shared/gst';
import type { Paise } from '@shared/money';
import type { AddressBlock, ReportRow, ReportSection, Voucher, VoucherType } from '@shared/types';
import { VOUCHERS } from '@shared/vouchers';
import { AppError, type Db } from '../db';
import { audit, diff } from './audit';
import { toEway, writeEway } from './ewayRecords';
import { writeSafely } from './files';
import { getCompany, getPrefs } from './settings';
import { getVoucher } from './vouchers';

/** Another document that already moved the same goods, such as the challan an invoice was made from. */
export interface EwayMoved { id: number; type: VoucherType; number: string; eway: string }

export interface EwayView {
  record: EwayRecord;
  /** The form: as saved, or filled in from the document and from last time. */
  details: EwayDetails;
  need: EwayNeed;
  state: EwayState;
  /** The document was changed after its file or e-Way bill was made. */
  stale: boolean;
  moved: EwayMoved | null;
  transporters: { name: string; id: string }[];
  vehicles: string[];
}

function docFor(db: Db, id: number): Voucher {
  const v = getVoucher(db, id);
  if (!EWAY_DOCS.includes(v.type)) throw new AppError('e-Way bills are made from invoices and delivery challans.');
  return v;
}
const label = (v: Pick<Voucher, 'type' | 'number'>): string => `${VOUCHERS[v.type].label} ${v.number}`;

/** An invoice and the challan it belongs to carry the same goods, so one e-Way bill is enough. */
function movedWith(db: Db, v: Pick<Voucher, 'id' | 'sourceId'>): EwayMoved | null {
  const r = db.get(`SELECT c.id, c.type, c.number, e.number AS eway FROM vouchers c JOIN ewayBills e ON e.voucherId = c.id AND e.number <> ''
    WHERE c.status = 'active' AND c.type IN ('invoice', 'challan') AND c.id <> ? AND (c.id = ? OR c.sourceId = ?) ORDER BY c.date, c.id LIMIT 1`, v.id, v.sourceId ?? 0, v.id);
  return r ? { id: r.id, type: r.type, number: r.number, eway: r.eway } : null;
}

/** What was filled in last time, for the same customer if there is one. */
function lastDetails(db: Db, v: Voucher): EwayDetails | null {
  const r = db.get(`SELECT e.details FROM ewayBills e JOIN vouchers x ON x.id = e.voucherId
    WHERE e.details <> '' AND e.voucherId <> ? AND x.partyId IS ? ORDER BY e.updatedAt DESC LIMIT 1`, v.id, v.partyId);
  return r ? (JSON.parse(r.details) as EwayDetails) : null;
}

export function ewayView(db: Db, id: number, on: ISODate = today()): EwayView {
  const v = docFor(db, id);
  const company = getCompany(db);
  const record = v.eway ?? EMPTY_EWAY;
  const draft = ewayDraft(v, company, lastDetails(db, v));
  // A PIN code added to the company or the customer afterwards fills the gap in a half-finished form.
  const gaps = (saved: EwayPlace, now: EwayPlace): EwayPlace => ({ address: saved.address || now.address, place: saved.place || now.place, pincode: saved.pincode || now.pincode, stateCode: saved.stateCode || now.stateCode });
  const details = record.details ? { ...record.details, from: record.details.otherFrom ? record.details.from : gaps(record.details.from, draft.from), to: gaps(record.details.to, draft.to) } : draft;
  const need = needFor(v, company, getPrefs(db), details);
  const moved = movedWith(db, v);
  const used = db.all<{ details: string }>("SELECT details FROM ewayBills WHERE details <> '' ORDER BY updatedAt DESC LIMIT 200").map((r) => JSON.parse(r.details) as EwayDetails);
  const transporters = new Map<string, { name: string; id: string }>();
  for (const d of used) if (d.transporterName && !transporters.has(d.transporterName.toLowerCase())) transporters.set(d.transporterName.toLowerCase(), { name: d.transporterName, id: d.transporterId });
  return {
    record, details, need, moved, state: ewayState(record, need.needed && !moved, on), stale: !!record.stamp && record.stamp !== ewayStamp(v),
    transporters: [...transporters.values()].slice(0, 30), vehicles: [...new Set(used.map((d) => d.vehicleNo).filter(Boolean))].slice(0, 30),
  };
}

/* ------------------------------ The form ------------------------------ */

const line = (s: unknown, max: number): string => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const block = (s: unknown): string => String(s ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join('\n').slice(0, 400);
const place = (p: Partial<EwayPlace> | undefined): EwayPlace => ({
  address: block(p?.address), place: line(p?.place, 50), pincode: line(p?.pincode, 10).replace(/\D/g, ''), stateCode: line(p?.stateCode, 2),
});

function cleanDetails(d: EwayDetails): EwayDetails {
  const mode = EWAY_MODES.find((m) => m.value === d.mode)?.value ?? 1;
  return {
    reason: EWAY_REASONS.find((r) => r.value === d.reason)?.value ?? (d.reason === 1 ? 1 : 8), reasonNote: line(d.reasonNote, 100),
    otherFrom: !!d.otherFrom, from: place(d.from), to: place(d.to), mode,
    distance: Number.isFinite(d.distance) ? Math.max(0, Math.round(d.distance)) : 0, vehicleNo: cleanVehicle(d.vehicleNo ?? '').slice(0, 15), vehicleType: d.vehicleType === 'O' ? 'O' : 'R',
    transporterName: line(d.transporterName, 100), transporterId: cleanGstin(d.transporterId ?? '').slice(0, 15),
    docNo: cleanDocNo(d.docNo ?? '').slice(0, 20), docDate: isISODate(d.docDate) ? d.docDate : '',
  };
}

/** What the edit log shows. */
const describe = (d: EwayDetails | null): Record<string, string> => (d ? {
  'e-Way bill, from': `${d.from.place} ${d.from.pincode}`.trim(), 'e-Way bill, to': `${d.to.place} ${d.to.pincode}`.trim(),
  'e-Way bill, by': EWAY_MODES.find((m) => m.value === d.mode)!.label, 'e-Way bill, distance': d.distance ? `${d.distance} km` : '', 'e-Way bill, vehicle': d.vehicleNo,
  'e-Way bill, transporter': `${d.transporterName} ${d.transporterId}`.trim(), 'e-Way bill, transport document': d.docNo ? `${d.docNo} ${formatDate(d.docDate)}`.trim() : '',
} : {});

export function saveEwayDetails(db: Db, id: number, input: EwayDetails): EwayView {
  return db.tx(() => {
    const v = docFor(db, id);
    const details = cleanDetails(input);
    const changes = diff(describe(v.eway?.details ?? null), describe(details)).filter((c) => c.before || c.after);
    writeEway(db, id, { details });
    if (changes.length) audit(db, 'edited', 'voucher', id, label(v), changes);
    return ewayView(db, id);
  });
}

/* ------------------------------ The file ------------------------------ */

export interface EwayFileResult {
  file: string;
  made: { id: number; number: string }[];
  failed: { id: number; number: string; name: string; problems: string[] }[];
}

/** Makes one file for the portal from all the documents that are ready, and says what is missing from the others. */
export function makeEwayFile(db: Db, folder: string, ids: number[], on: ISODate = today()): EwayFileResult {
  const company = getCompany(db);
  const result: EwayFileResult = { file: '', made: [], failed: [] };
  const ready: { v: Voucher; details: EwayDetails }[] = [];
  const bills = [];
  for (const id of new Set(ids)) {
    const v = docFor(db, id);
    const view = ewayView(db, id, on);
    const fail = (problems: string[]) => result.failed.push({ id, number: v.number, name: v.partyName, problems });
    if (view.record.number) { fail([`It already has e-Way bill ${ewayNumberText(view.record.number)}.`]); continue; }
    const errors = ewayProblems(v, company, view.details, on).filter((p) => p.level === 'error').map((p) => p.text);
    if (errors.length) { fail(errors); continue; }
    ready.push({ v, details: view.details });
    bills.push(ewayBill(v, company, view.details));
  }
  if (!ready.length) return result;

  const data = JSON.stringify(ewayFile(bills), null, 2);
  if (Buffer.byteLength(data) > 5_000_000) throw new AppError('The file would be larger than the 5 MB the portal accepts. Choose fewer documents at a time.');
  // No spaces or brackets in the name, so any upload form accepts it.
  const base = ready.length === 1 ? `EWB_${safeName(ready[0].v.number, 60).replace(/[^A-Za-z0-9-]+/g, '-')}_${formatDate(on)}` : `EWB_${ready.length}-documents_${formatDate(on)}`;
  const dir = path.join(folder, `FY ${fyOf(on)}`, 'e-Way bills');
  let file = path.join(dir, `${base}.json`);
  for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `${base}_${n}.json`);
  writeSafely(file, data);
  db.tx(() => {
    for (const { v, details } of ready) {
      writeEway(db, v.id, { details, fileAt: new Date().toISOString(), file, stamp: ewayStamp(v), skip: '' });
      audit(db, 'edited', 'voucher', v.id, label(v), [{ field: 'e-Way bill file', before: '', after: path.basename(file) }]);
    }
  });
  return { ...result, file, made: ready.map(({ v }) => ({ id: v.id, number: v.number })) };
}

/* ------------------------------ What came back from the portal ------------------------------ */

export function setEwayNumber(db: Db, id: number, input: { number: string; madeOn: ISODate | ''; validTo: ISODate | '' }, on: ISODate = today()): EwayView {
  return db.tx(() => {
    const v = docFor(db, id);
    const problem = ewayNumberProblem(input.number);
    if (problem) throw new AppError(problem, 'number');
    const number = cleanEwayNumber(input.number);
    const twin = db.get('SELECT v.type, v.number FROM ewayBills e JOIN vouchers v ON v.id = e.voucherId WHERE e.number = ? AND e.voucherId <> ?', number, id);
    if (twin) throw new AppError(`This number is already entered for ${VOUCHERS[twin.type as VoucherType].label.toLowerCase()} ${twin.number}.`, 'number');
    if (!isISODate(input.madeOn)) throw new AppError('Enter the date the portal made it.', 'madeOn');
    if (input.madeOn < v.date) throw new AppError(`It cannot be made before the ${VOUCHERS[v.type].label.toLowerCase()} (${formatDate(v.date)}).`, 'madeOn');
    if (input.madeOn > on) throw new AppError('This date is in the future.', 'madeOn');
    if (input.validTo && !isISODate(input.validTo)) throw new AppError('Enter a valid date.', 'validTo');
    if (input.validTo && input.validTo < input.madeOn) throw new AppError('It cannot end before it was made.', 'validTo');
    const before = v.eway ?? EMPTY_EWAY;
    const after = writeEway(db, id, { number, madeOn: input.madeOn, validTo: input.validTo || null, skip: '', stamp: before.stamp || ewayStamp(v), details: before.details ?? ewayView(db, id, on).details });
    const show = (r: EwayRecord) => ({ 'e-Way bill no.': r.number, 'e-Way bill made on': formatDate(r.madeOn), 'e-Way bill valid until': formatDate(r.validTo) });
    const changes = diff(show(before), show(after));
    if (changes.length) audit(db, 'edited', 'voucher', id, label(v), changes);
    return ewayView(db, id, on);
  });
}

/** After it was cancelled on the portal, so that a new one can be made. */
export function clearEwayNumber(db: Db, id: number): EwayView {
  return db.tx(() => {
    const v = docFor(db, id);
    if (v.eway?.number) {
      writeEway(db, id, { number: '', madeOn: null, validTo: null, fileAt: null, file: '', stamp: '' });
      audit(db, 'edited', 'voucher', id, label(v), [{ field: 'e-Way bill no.', before: v.eway.number, after: '' }]);
    }
    return ewayView(db, id);
  });
}

/** Marks a document as not needing one, or takes the mark away again with a blank reason. */
export function skipEway(db: Db, id: number, reason: string): EwayView {
  return db.tx(() => {
    const v = docFor(db, id);
    if (v.eway?.number) throw new AppError('This document already has an e-Way bill.');
    const skip = line(reason, 120);
    const before = v.eway?.skip ?? '';
    if (skip !== before) {
      writeEway(db, id, { skip });
      audit(db, 'edited', 'voucher', id, label(v), [{ field: 'e-Way bill not needed', before, after: skip }]);
    }
    return ewayView(db, id);
  });
}

export function ewayFilePath(db: Db, id: number): string {
  const file = docFor(db, id).eway?.file;
  if (!file || !fs.existsSync(file)) throw new AppError('The file is no longer there. Make it again.');
  return file;
}

/* ------------------------------ Lists ------------------------------ */

interface EwayRow {
  id: number; type: VoucherType; number: string; date: ISODate; name: string; toState: string; toPlace: string; need: EwayNeed; state: EwayState; record: EwayRecord | null; moved: EwayMoved | null;
}

/** Every invoice and challan of a period, worked out together so that long lists stay fast. */
function ewayRows(db: Db, from: ISODate, to: ISODate, on: ISODate): EwayRow[] {
  const company = getCompany(db);
  const limits = ewayLimits(getPrefs(db), company.stateCode);
  const rows = db.all(`
    SELECT v.id, v.type, v.number, v.date, v.partyName, v.supplyType, v.sourceId, v.billTo, v.shipTo, e.voucherId AS hasEway, e.details, e.fileAt, e.file, e.stamp, e.number AS ewayNo, e.madeOn, e.validTo, e.skip,
      COALESCE((SELECT SUM(i.taxable + i.cgst + i.sgst + i.igst) FROM voucherItems i WHERE i.voucherId = v.id AND i.kind <> 'service' AND i.hsn NOT LIKE '99%' AND i.gstRate > 0), 0) AS goods,
      COALESCE((SELECT SUM(i.taxable) FROM voucherItems i WHERE i.voucherId = v.id AND i.kind <> 'service' AND i.hsn NOT LIKE '99%' AND i.gstRate = 0), 0) AS exempt
    FROM vouchers v LEFT JOIN ewayBills e ON e.voucherId = v.id
    WHERE v.status = 'active' AND v.type IN ('invoice', 'challan') AND v.date BETWEEN ? AND ? ORDER BY v.date, v.id`, from, to);
  return rows.map((r) => {
    const record = r.hasEway ? toEway({ ...r, number: r.ewayNo }) : null;
    const billTo = r.billTo ? (JSON.parse(r.billTo) as AddressBlock) : null;
    const shipTo = r.shipTo ? (JSON.parse(r.shipTo) as AddressBlock) : null;
    const d = record?.details ?? null;
    const toState = d?.to.stateCode || shipTo?.stateCode || billTo?.stateCode || company.stateCode;
    const need = ewayNeed({ goods: r.goods, exempt: r.exempt, supplyType: r.supplyType, limits, toState, fromState: d?.otherFrom ? d.from.stateCode : company.stateCode });
    const moved = movedWith(db, { id: r.id, sourceId: r.sourceId });
    return {
      id: r.id, type: r.type, number: r.number, date: r.date, name: r.partyName, toState, toPlace: d?.to.place || shipTo?.city || billTo?.city || '', need, record, moved,
      state: ewayState(record, need.needed && !moved, on),
    };
  });
}

export interface EwayDue { id: number; number: string; name: string; value: Paise; state: EwayState }
/** Documents of the last few days whose goods may be about to leave without an e-Way bill. */
export function ewayDue(db: Db, on: ISODate = today()): EwayDue[] {
  if (!getPrefs(db).ewayRemind || !getCompany(db).gstin) return [];
  const rows = ewayRows(db, addDays(on, -7), on, on).filter((r) => r.state === 'due' || r.state === 'file');
  const source = new Map(rows.map((r) => [r.id, db.value<number | null>('SELECT sourceId FROM vouchers WHERE id = ?', r.id)]));
  // An invoice and its own challan are one load, so only the first of them is listed.
  return rows.filter((r) => !source.get(r.id) || !source.has(source.get(r.id)!)).map((r) => ({ id: r.id, number: r.number, name: r.name, value: r.need.value, state: r.state }));
}

const STATUS: Record<EwayState, string> = { done: 'Done', ended: 'Done', skip: 'Not needed', file: 'File made', due: 'To do', none: '' };

export function ewayReport(db: Db, from: ISODate, to: ISODate, on: ISODate = today()): ReportSection[] {
  const company = getCompany(db);
  const limits = ewayLimits(getPrefs(db), company.stateCode);
  const all = ewayRows(db, from, to, on).filter((r) => r.need.needed || r.state !== 'none');
  const rows: ReportRow[] = all.map((r) => ({
    link: { voucherId: r.id },
    cells: {
      date: r.date, number: r.number, name: r.name, to: [...new Set([r.toPlace, stateName(r.toState)])].filter(Boolean).join(', '), value: r.need.value,
      status: r.state === 'none' && r.moved ? `With ${r.moved.number}` : r.state === 'skip' ? `Not needed: ${r.record!.skip}` : STATUS[r.state],
      eway: r.record?.number ? ewayNumberText(r.record.number) : '', madeOn: r.record?.madeOn ?? null, validTo: r.record?.validTo ?? null,
      vehicle: r.record?.details?.vehicleNo ?? '', transporter: r.record?.details?.transporterName ?? '',
    },
  }));
  const count = (states: EwayState[]) => String(all.filter((r) => states.includes(r.state)).length);
  const money = (p: Paise) => new Intl.NumberFormat('en-IN').format(Math.round(p / 100));
  const section: ReportSection = {
    id: 'eway', title: 'e-Way Bills', landscape: true, rows,
    columns: [
      { key: 'date', label: 'Date', type: 'date', width: 12 }, { key: 'number', label: 'Document', width: 18 }, { key: 'name', label: 'Customer', width: 24 }, { key: 'to', label: 'Goods go to', width: 20 },
      { key: 'value', label: 'Goods with GST', type: 'money', width: 15 }, { key: 'status', label: 'Status', width: 18 }, { key: 'eway', label: 'e-Way bill no.', width: 21 },
      { key: 'madeOn', label: 'Made on', type: 'date', width: 12 }, { key: 'validTo', label: 'Valid until', type: 'date', width: 12 }, { key: 'vehicle', label: 'Vehicle', width: 14 }, { key: 'transporter', label: 'Transporter', width: 17 },
    ],
    figures: [{ label: 'To do', value: 0, plain: count(['due', 'file']) }, { label: 'Done', value: 0, plain: count(['done', 'ended']) }, { label: 'Not needed', value: 0, plain: count(['skip']) }],
    notes: [
      `Listed: goods worth more than ₹${money(limits.outside)} to other states${company.stateCode ? `, or more than ₹${money(limits.inside)} inside ${stateName(company.stateCode)}` : ''}, with GST. You can change these limits in Settings > e-Way bill.`,
      'Services and goods at 0% GST are not counted. Job work and a few other movements need one at any value, so please check those yourself.',
    ],
  };
  return [section];
}
