import { renderDocument } from './layouts';
import { buildPrintModel, type CopyKind, type PrintableDoc, type PrintSource } from './model';
import type { Voucher } from '../types';

export * from './defaults';
export * from './model';
export { paginate } from './paginate';
export { esc, inkOn } from './layouts';

/** The finished page for a document, with one copy after another when several are asked for. */
export function documentHtml(src: Omit<PrintSource, 'copy'>, copies: CopyKind[] = ['original']): string {
  const models = (copies.length ? copies : (['original'] as CopyKind[])).map((copy) => buildPrintModel({ ...src, copy }));
  return renderDocument(src.template.layout, models, `${models[0].title} ${src.doc.number}`);
}

export function printableFromVoucher(v: Voucher): PrintableDoc {
  const original = v.links.find((l) => l.id === v.againstId);
  return {
    type: v.type, number: v.number, date: v.date, dueDate: v.dueDate, billTo: v.billTo, shipTo: v.shipTo, refs: v.refs, pos: v.pos,
    supplyType: v.supplyType, taxMode: v.taxMode, reverseCharge: v.reverseCharge, lines: v.lines, docDiscount: v.docDiscount, roundOffOn: v.roundOffOn,
    terms: v.terms, notes: v.notes, cancelled: v.status === 'cancelled', refNo: v.refNo, refDate: v.refDate,
    against: original ? { number: original.number, date: original.date } : null,
    eway: v.eway?.number ? { number: v.eway.number, vehicleNo: v.eway.details?.vehicleNo ?? '' } : null,
  };
}
export { voucherHtml } from './voucher';
export { cellText, isNumeric, reportCsv, reportHtml } from './report';
