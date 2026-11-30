import type ExcelJS from 'exceljs';
import qrcode from 'qrcode-generator';
import { mulDiv, percentOf, toRupees } from '@shared/money';
import { FONTS, inkOn, upiLink, type PrintModel, type PrintParty } from '@shared/print';
import type { ColType, Company, LayoutId, Report, ReportColumn, ReportRow, ReportSection } from '@shared/types';
import { excelLib } from '../libs';

type Sheet = ExcelJS.Worksheet;

/* ------------------------------ Number formats ------------------------------ */

const LAKH = '##\\,##\\,##0.00';
const CRORE = '##\\,##\\,##\\,##0.00';
/**
 * Indian digit grouping (12,34,567.00) on any computer, whatever its regional settings.
 *
 * Small values, including negatives, must match the FIRST part. LibreOffice leaves out
 * the minus sign when a negative number falls through to the last part, which would
 * print a 500 discount as if it were added. Known negatives get a one-part format.
 */
export function moneyFormat(rupees: number, prefix = ''): string {
  const p = prefix && `"${prefix}"`;
  if (rupees < 0) return p + (rupees <= -1e7 ? CRORE : rupees <= -1e5 ? LAKH : '#,##0.00');
  return `[<100000]${p}#,##0.00;[<10000000]${p}${LAKH};${p}${CRORE}`;
}
function balanceFormat(rupees: number): string {
  const size = Math.abs(rupees);
  const f = size >= 1e7 ? CRORE : size >= 1e5 ? LAKH : '#,##0.00';
  return `${f}" Dr";${f}" Cr";0.00`;
}
const qtyFormat = (n: number, unit = ''): string => `${Number.isInteger(n) ? '#,##0' : '#,##0.0##'}${unit ? ` "${unit.replace(/"/g, '')}"` : ''}`;
const excelDate = (iso: string): Date => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const argb = (hex: string): string => `FF${hex.slice(1).toUpperCase()}`;
const tint = (hex: string, keep: number): string =>
  `FF${[1, 3, 5].map((i) => Math.round(255 - (255 - parseInt(hex.slice(i, i + 2), 16)) * keep).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
const solid = (color: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: color } });

export function newWorkbook(company: string): ExcelJS.Workbook {
  const wb = new (excelLib().Workbook)();
  wb.creator = 'Static Power System Billing Software';
  wb.company = company;
  wb.created = new Date();
  wb.calcProperties.fullCalcOnLoad = true;
  return wb;
}
export async function workbookBytes(wb: ExcelJS.Workbook): Promise<Buffer> {
  return Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}

/** Excel allows 31 characters, no \ / ? * [ ] : and no two sheets with the same name. */
export function sheetName(wb: ExcelJS.Workbook, wanted: string): string {
  const clean = wanted.replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').replace(/^'+|'+$/g, '').trim();
  // A long name is cut between words, without leaving half a bracket.
  const short = clean.length <= 31 ? clean : clean.slice(0, 32).replace(/\s\S*$/, '').replace(/\s*\([^)]*$/, '').slice(0, 31);
  const base = short || clean.slice(0, 31) || 'Sheet';
  let name = base;
  for (let n = 2; wb.worksheets.some((s) => s.name.toLowerCase() === name.toLowerCase()); n++) {
    const tail = ` (${n})`;
    name = base.slice(0, 31 - tail.length) + tail;
  }
  return name;
}

/* ------------------------------ Pictures ------------------------------ */

/** Width and height of a PNG or JPEG. */
export function imageSize(b: Buffer): { width: number; height: number } | null {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length > 4 && b.readUInt16BE(0) === 0xffd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}
interface Picture { id: number; width: number; height: number }
function picture(wb: ExcelJS.Workbook, dataUrl: string, maxWidth: number, maxHeight: number): Picture | null {
  const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(dataUrl);
  if (!m) return null;
  const size = imageSize(Buffer.from(m[2], 'base64'));
  if (!size || !size.width || !size.height) return null;
  const k = Math.min(maxWidth / size.width, maxHeight / size.height);
  return { id: wb.addImage({ base64: m[2], extension: m[1] as 'png' | 'jpeg' }), width: Math.round(size.width * k), height: Math.round(size.height * k) };
}

/* ------------------------------ Invoice ------------------------------ */

const THIN: Partial<ExcelJS.Border> = { style: 'thin' };

/**
 * An editable copy of the document in the familiar layout. Amounts and totals are live
 * formulas, used only where they give exactly the saved figure.
 */
export function invoiceWorkbook(m: PrintModel, layout: LayoutId, upiAmount: number): ExcelJS.Workbook {
  const wb = newWorkbook(m.seller.name);
  const ws = wb.addWorksheet(sheetName(wb, m.number || m.title), {
    pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true, margins: { left: 0.35, right: 0.35, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 } },
    views: [{ showGridLines: false }],
  });
  const font = FONTS[m.config.font].excel;
  const coloured = layout === 'modern' || layout === 'executive' || layout === 'detailed';
  const line: Partial<ExcelJS.Border> = { ...THIN, color: { argb: coloured ? tint(m.config.accent, 0.55) : 'FF000000' } };
  const LAST = 8;
  [6, 38, 15, 11, 15, 8, 14, 18].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  let r = 0;

  const put = (row: number, col: number, value: ExcelJS.CellValue, opt: { to?: number; bold?: boolean; size?: number; align?: 'left' | 'center' | 'right'; wrap?: boolean; italic?: boolean; color?: string; fmt?: string; underline?: boolean } = {}) => {
    const cell = ws.getCell(row, col);
    if (opt.to && opt.to > col) ws.mergeCells(row, col, row, opt.to);
    cell.value = value;
    cell.font = { name: font, size: opt.size ?? 11, bold: opt.bold, italic: opt.italic, underline: opt.underline, color: opt.color ? { argb: opt.color } : undefined };
    cell.alignment = { horizontal: opt.align ?? 'left', vertical: 'middle', wrapText: opt.wrap };
    if (opt.fmt) cell.numFmt = opt.fmt;
    return cell;
  };
  /** Draws a border around a block of cells without disturbing lines inside it. */
  const frame = (r1: number, c1: number, r2: number, c2: number) => {
    for (let i = r1; i <= r2; i++) {
      for (let j = c1; j <= c2; j++) {
        const cell = ws.getCell(i, j);
        cell.border = {
          ...cell.border,
          ...(i === r1 ? { top: line } : {}), ...(i === r2 ? { bottom: line } : {}), ...(j === c1 ? { left: line } : {}), ...(j === c2 ? { right: line } : {}),
        };
      }
    }
  };
  const lines = (n: number, text: string, width: number) => Math.max(n, ...text.split('\n').map((s) => Math.ceil(s.length / width)).concat(text.split('\n').length));
  const headFill = coloured ? solid(argb(m.config.accent)) : undefined;
  const headInk = coloured ? argb(inkOn(m.config.accent)) : undefined;
  const heading = (row: number, c1: number, c2: number) => { if (headFill) for (let c = c1; c <= c2; c++) ws.getCell(row, c).fill = headFill; };

  if (m.copyLabel) put(++r, 5, m.copyLabel, { to: LAST, align: 'right', size: 10 });
  put(++r, 1, m.title, { to: LAST, bold: true, size: 14, align: 'center', color: coloured ? argb(m.config.accent) : undefined });
  if (m.cancelled) put(++r, 1, 'CANCELLED', { to: LAST, bold: true, size: 14, align: 'center', color: 'FFC1121F' });

  // Seller on the left, reference boxes on the right.
  const top = r + 1;
  const sellerLines: { text: string; bold?: boolean; size?: number }[] = [];
  if (layout !== 'letterhead') {
    sellerLines.push({ text: m.seller.name, bold: true, size: 13 });
    if (m.seller.tagline) sellerLines.push({ text: m.seller.tagline });
    for (const l of m.seller.lines) sellerLines.push({ text: l });
    if (m.seller.phone) sellerLines.push({ text: `PH: ${m.seller.phone}` });
    for (const l of m.seller.contact) sellerLines.push({ text: l });
  }
  if (m.seller.gstin) sellerLines.push({ text: `GSTIN/UIN: ${m.seller.gstin}`, bold: true });
  if (m.seller.udyam) sellerLines.push({ text: `Udyam: ${m.seller.udyam}` });
  const boxes = [{ label: m.numberLabel, value: m.number }, { label: 'Dated', value: m.date }, ...m.refs];
  if (boxes.length % 2) boxes.push({ label: '', value: '' });
  const logo = picture(wb, m.seller.logo, 260, 62);
  const logoRows = logo ? 4 : 0;
  const topRows = Math.max(sellerLines.length + logoRows, boxes.length);
  if (logo) ws.addImage(logo.id, { tl: { col: 0.15, row: top - 1 + 0.2 } as ExcelJS.Anchor, ext: { width: logo.width, height: logo.height } });
  sellerLines.forEach((l, i) => put(top + logoRows + i, 1, l.text, { to: 2, bold: l.bold, size: l.size }));
  frame(top, 1, top + topRows - 1, 2);
  boxes.forEach((b, i) => {
    const row = top + Math.floor(i / 2) * 2;
    const [c1, c2] = i % 2 ? [6, LAST] : [3, 5];
    put(row, c1, b.label, { to: c2, size: 9.5 });
    put(row + 1, c1, b.value, { to: c2, bold: true });
    const end = Math.floor(i / 2) === boxes.length / 2 - 1 ? top + topRows - 1 : row + 1;
    frame(row, c1, end, c2);
  });
  r = top + topRows - 1;

  // Addresses.
  const partyText = (p: PrintParty) => [
    { text: p.name, bold: true }, ...p.lines.map((text) => ({ text, bold: false })), ...(p.gstin ? [{ text: `GSTIN: ${p.gstin}`, bold: true }] : []),
    ...(p.state ? [{ text: `State: ${p.state}`, bold: false }] : []), ...(p.phone ? [{ text: `Ph: ${p.phone}`, bold: false }] : []),
  ];
  const left = partyText(m.billTo);
  const right = m.shipTo ? partyText(m.shipTo) : [];
  const leftEnd = m.shipTo ? 2 : LAST;
  r++;
  put(r, 1, m.billToLabel, { to: leftEnd, bold: true, color: headInk });
  if (m.shipTo) put(r, 3, m.shipToLabel, { to: LAST, bold: true, align: 'center', color: headInk });
  heading(r, 1, LAST);
  frame(r, 1, r, leftEnd);
  if (m.shipTo) frame(r, 3, r, LAST);
  const partyRows = Math.max(left.length, right.length) + 1;
  left.forEach((l, i) => put(r + 1 + i, 1, l.text, { to: leftEnd, bold: l.bold }));
  right.forEach((l, i) => put(r + 1 + i, 3, l.text, { to: LAST, bold: l.bold }));
  frame(r + 1, 1, r + partyRows, leftEnd);
  if (m.shipTo) frame(r + 1, 3, r + partyRows, LAST);
  r += partyRows;

  // Items.
  r++;
  const headRow = r;
  ['S. No.', m.config.itemLabel, 'HSN/SAC', 'Quantity', 'Rate', 'Per', 'Disc. %', 'Amount'].forEach((h, i) => {
    put(r, i + 1, h, { bold: true, align: 'center', wrap: true, color: headInk });
    frame(r, i + 1, r, i + 1);
  });
  heading(r, 1, LAST);
  ws.getRow(r).height = 30;
  const first = r + 1;
  const t = m.totals;
  m.lines.forEach((l, i) => {
    r++;
    const qty = Number(l.qty.replace(/,/g, ''));
    const rate = Number(l.rate.replace(/,/g, ''));
    const disc = Number(l.discount.replace('%', '')) || 0;
    const amount = toRupees(t.lines[i].amount);
    put(r, 1, i + 1, { align: 'center' });
    put(r, 2, l.details ? { richText: [{ text: l.name, font: { name: font, size: 11, bold: true } }, { text: `\n${l.details}`, font: { name: font, size: 9.5 } }] } : l.name, { bold: true, wrap: true });
    put(r, 3, l.hsn, { align: 'center' });
    put(r, 4, qty, { align: 'center', fmt: qtyFormat(qty, l.unit) });
    put(r, 5, rate, { align: 'right', fmt: moneyFormat(rate) });
    put(r, 6, l.unit, { align: 'center' });
    put(r, 7, disc || null, { align: 'center', fmt: '0.##' });
    // Excel rounds the same way only when the result agrees, so check before using a formula.
    const same = Math.round(Number((qty * rate * (1 - disc / 100) * 100).toPrecision(13))) === t.lines[i].amount;
    put(r, 8, same ? { formula: `ROUND(D${r}*E${r}*(1-G${r}/100),2)`, result: amount } : amount, { align: 'right', fmt: moneyFormat(amount) });
    for (let c = 1; c <= LAST; c++) ws.getCell(r, c).alignment = { ...ws.getCell(r, c).alignment, vertical: 'top' };
    ws.getRow(r).height = 15.5 * lines(1, l.details ? `${l.name}\n${l.details}` : l.name, 40);
  });
  const last = r;
  r += Math.max(1, 7 - m.lines.length);

  const sumLine = (label: string, rupees: number, formula?: string) => {
    r++;
    put(r, 2, label, { bold: true, align: 'right' });
    put(r, 8, formula ? { formula, result: rupees } : rupees, { align: 'right', fmt: label === 'Rounded Off' ? '#,##0.00' : moneyFormat(rupees) });
    return r;
  };
  const subtotalRow = sumLine('Subtotal', toRupees(t.subtotal), m.lines.length ? `SUM(H${first}:H${last})` : undefined);
  if (t.docDiscount) sumLine('Less: Discount', -toRupees(t.docDiscount));
  const baseOk = t.byRate.length === 1;
  const taxableRef = t.docDiscount ? `(H${subtotalRow}+H${subtotalRow + 1})` : `H${subtotalRow}`;
  const taxLine = (label: string, value: number, rate: number) =>
    sumLine(label, toRupees(value), baseOk && percentOf(t.taxable, rate) === value ? `ROUND(${taxableRef}*${rate}/100,2)` : undefined);
  const taxed = m.sums.some((s) => /GST/.test(s.label));
  if (taxed) {
    for (const x of t.byRate.filter((y) => y.rate > 0)) {
      if (m.mode === 'intra') { taxLine(`${m.sgstLabel} ${x.rate / 2}%`, x.sgst, x.rate / 2); taxLine(`CGST ${x.rate / 2}%`, x.cgst, x.rate / 2); }
      if (m.mode === 'inter') taxLine(`IGST ${x.rate}%`, x.igst, x.rate);
    }
  }
  if (m.sums.some((s) => s.label === 'Rounded Off')) {
    const span = `SUM(H${subtotalRow}:H${r})`;
    const exact = t.total - t.roundOff;
    sumLine('Rounded Off', toRupees(t.roundOff), mulDiv(exact, 1, 100) * 100 === t.total ? `ROUND(${span},0)-${span}` : undefined);
  }
  for (let c = 1; c <= LAST; c++) frame(first, c, r, c);
  const lastSum = r;
  r++;
  put(r, 2, 'Total', { bold: true, align: 'center' });
  const units = new Set(m.lines.map((l) => l.unit));
  if (units.size === 1 && m.lines.length) {
    const q = m.lines.reduce((n, l) => n + Number(l.qty.replace(/,/g, '')), 0);
    put(r, 4, { formula: `SUM(D${first}:D${last})`, result: q }, { bold: true, align: 'center', fmt: qtyFormat(q, m.lines[0].unit) });
  }
  const totalRupees = toRupees(t.total);
  put(r, 8, { formula: `SUM(H${subtotalRow}:H${lastSum})`, result: totalRupees }, { bold: true, align: 'right', size: 12, fmt: moneyFormat(totalRupees, '₹ ') });
  for (let c = 1; c <= LAST; c++) frame(r, c, r, c);

  // Words.
  r++;
  put(r, 1, 'Amount chargeable (in words):', { to: 5, size: 10 });
  put(r, 6, 'E. & O.E', { to: LAST, align: 'right', italic: true, size: 10 });
  put(r + 1, 1, m.words, { to: LAST, bold: true, wrap: true });
  ws.getRow(r + 1).height = 15.5 * lines(1, m.words, 105);
  frame(r, 1, r + 1, LAST);
  r += 1;

  // HSN table.
  if (m.taxRows.length) {
    const intra = m.mode === 'intra';
    const cell = (row: number, col: number, value: ExcelJS.CellValue, to = col, bold = false, align: 'center' | 'right' = 'right', fmt?: string, bottom = row) => {
      if (bottom > row) ws.mergeCells(row, col, bottom, to);
      put(row, col, value, { to: bottom > row ? undefined : to, bold, align, fmt, size: 10, wrap: bottom > row });
      frame(row, col, bottom, to);
    };
    const num = toRupees;
    const amount = (row: number, col: number, value: number, formula?: string, bold = false, to = col) =>
      cell(row, col, formula ? { formula, result: num(value) } : num(value), to, bold, 'right', moneyFormat(num(value)));
    const pctText = (n: number) => `${Number(n.toFixed(3))}%`;
    const h = r + 1;
    r = h + 1;
    cell(h, 1, 'HSN/SAC', 2, true, 'center', undefined, r);
    cell(h, 3, 'Taxable Value', 3, true, 'center', undefined, r);
    cell(h, 8, 'Total Tax', 8, true, 'center', undefined, r);
    const groups: [string, number, number][] = intra ? [['CGST', 4, 5], [m.sgstLabel, 6, 7]] : [['IGST', 4, 7]];
    for (const [label, from, to] of groups) {
      cell(h, from, label, to, true, 'center');
      cell(r, from, 'Rate', from, true, 'center');
      cell(r, from + 1, 'Amount', to, true, 'center');
    }
    const a = r + 1;
    for (const x of t.byHsn) {
      r++;
      cell(r, 1, x.hsn || '-', 2, false, 'center');
      amount(r, 3, x.taxable);
      if (intra) {
        cell(r, 4, pctText(x.rate / 2), 4);
        amount(r, 5, x.cgst);
        cell(r, 6, pctText(x.rate / 2), 6);
        amount(r, 7, x.sgst);
      } else {
        cell(r, 4, pctText(x.rate), 4);
        amount(r, 5, x.igst, undefined, false, 7);
      }
      amount(r, 8, x.cgst + x.sgst + x.igst, intra ? `E${r}+G${r}` : `E${r}`);
    }
    const b = r;
    r++;
    const total = (col: string) => `SUM(${col}${a}:${col}${b})`;
    cell(r, 1, 'Total', 2, true, 'center');
    amount(r, 3, t.taxable, total('C'), true);
    cell(r, 4, '');
    if (intra) {
      amount(r, 5, t.cgst, total('E'), true);
      cell(r, 6, '');
      amount(r, 7, t.sgst, total('G'), true);
    } else amount(r, 5, t.igst, total('E'), true, 7);
    amount(r, 8, t.tax, total('H'), true);
  }

  // Notes, bank details and UPI code.
  const notes: { text: string; bold?: boolean }[] = [
    ...m.statutory.map((text) => ({ text, bold: true })), ...(m.notes.length ? [{ text: 'Remarks', bold: true }, ...m.notes.map((text) => ({ text }))] : []),
    ...(m.bank.length ? [{ text: 'BANK DETAILS:', bold: true }, ...m.bank.map((x) => ({ text: `${x.label}: ${x.value}` }))] : []),
  ];
  if (notes.length || m.upi) {
    const start = r + 1;
    const count = Math.max(notes.length, m.upi ? 7 : 0);
    notes.forEach((n, i) => put(start + i, 1, n.text, { to: 5, bold: n.bold }));
    if (m.upi) {
      const qr = qrcode(0, 'M');
      qr.addData(upiLink(m.upi.id, m.seller.name, upiAmount, m.number));
      qr.make();
      const gif = /^data:image\/gif;base64,(.+)$/.exec(qr.createDataURL(4, 4));
      if (gif) ws.addImage(wb.addImage({ base64: gif[1], extension: 'gif' }), { tl: { col: 6.2, row: start - 1 + 0.2 } as ExcelJS.Anchor, ext: { width: 108, height: 108 } });
      put(start + count - 1, 6, `Scan to pay by UPI: ${m.upi.id}`, { to: LAST, size: 9, align: 'right' });
    }
    frame(start, 1, start + count - 1, LAST);
    r = start + count - 1;
  }

  // Declaration, terms and signature.
  const texts: { text: string; bold?: boolean; head?: boolean }[] = [
    ...(m.declaration ? [{ text: 'Declaration', head: true }, { text: m.declaration }] : []),
    ...(m.terms.length ? [{ text: 'Terms & Conditions', head: true }, ...m.terms.map((text) => ({ text }))] : []),
  ];
  const start = r + 1;
  const count = Math.max(7, texts.length);
  texts.forEach((x, i) => {
    put(start + i, 1, x.text, { to: 3, size: 10, wrap: true, underline: x.head });
    ws.getRow(start + i).height = 15 * lines(1, x.text, 62);
  });
  put(start, 4, `For ${m.seller.name}`, { to: LAST, bold: true, align: 'right' });
  put(start + count - 1, 4, m.signatory, { to: LAST, bold: true, align: 'right' });
  const stamp = picture(wb, m.stamp, 150, 78);
  const sign = picture(wb, m.signature, 150, 70);
  if (stamp) ws.addImage(stamp.id, { tl: { col: sign ? 4.1 : 6.1, row: start + 0.1 } as ExcelJS.Anchor, ext: { width: stamp.width, height: stamp.height } });
  if (sign) ws.addImage(sign.id, { tl: { col: 6.2, row: start + 0.2 } as ExcelJS.Anchor, ext: { width: sign.width, height: sign.height } });
  frame(start, 1, start + count - 1, 3);
  frame(start, 4, start + count - 1, LAST);
  r = start + count - 1;
  for (const s of [m.jurisdiction, m.footer]) if (s) put(++r, 1, s, { to: LAST, align: 'center', size: 10 });

  for (let i = 1; i <= r; i++) ws.getRow(i).height ??= 16;
  ws.pageSetup.printArea = `A1:H${r}`;
  ws.pageSetup.printTitlesRow = `${headRow}:${headRow}`;
  return wb;
}

/* ------------------------------ Reports ------------------------------ */

const HEAD = 'FF2F3CA8';
const numberTypes: ColType[] = ['money', 'balance', 'qty', 'rate', 'int', 'pct'];

const isNumeric = (c?: ReportColumn): boolean => !!c && numberTypes.includes(c.type ?? 'text');
/** Text right after a number column gets a small gap, or the two would touch. */
const gapBefore = (columns: ReportColumn[], i: number): number => (!isNumeric(columns[i]) && isNumeric(columns[i - 1]) ? 1 : 0);

function writeCell(cell: ExcelJS.Cell, value: ReportRow['cells'][string] | undefined, type: ColType = 'text'): void {
  const isNumber = numberTypes.includes(type);
  cell.alignment = { vertical: 'top', horizontal: isNumber ? 'right' : 'left', wrapText: type === 'text' };
  if (value === null || value === undefined || value === '') return;
  switch (type) {
    case 'money': { const v = toRupees(Number(value)); cell.value = v; cell.numFmt = moneyFormat(v); break; }
    case 'balance': { const v = toRupees(Number(value)); cell.value = v; cell.numFmt = balanceFormat(v); break; }
    case 'date': cell.value = excelDate(String(value)); cell.numFmt = 'dd-mm-yyyy'; break;
    case 'gstdate': cell.value = excelDate(String(value)); cell.numFmt = 'dd-mmm-yyyy'; break;
    case 'qty': cell.value = Number(value); cell.numFmt = qtyFormat(Number(value)); break;
    case 'rate': cell.value = Number(value); cell.numFmt = moneyFormat(Number(value)); break;
    case 'int': cell.value = Number(value); cell.numFmt = '#,##0'; break;
    case 'pct': cell.value = Number(value); cell.numFmt = '0.0##"%"'; break;
    default: cell.value = String(value);
  }
}

export function addReportSheet(wb: ExcelJS.Workbook, name: string, title: string, period: string, s: ReportSection, company: Company): Sheet {
  const ws = wb.addWorksheet(sheetName(wb, name));
  const count = s.columns.length;
  s.columns.forEach((c, i) => { ws.getColumn(i + 1).width = Math.max(8, (c.width ?? 14) + 1 + gapBefore(s.columns, i)); });
  const banner = (text: string, size: number, bold: boolean) => {
    const row = ws.addRow([text]);
    row.getCell(1).font = { name: 'Calibri', size, bold, color: { argb: bold ? 'FF151A2D' : 'FF4E566E' } };
    return row;
  };
  banner(company.name, 14, true);
  banner([title, period].filter(Boolean).join('  |  '), 11, false);
  if (company.gstin) banner(`GSTIN: ${company.gstin}`, 10, false);
  ws.addRow([]);

  const head = ws.addRow(s.columns.map((c) => c.label));
  head.height = s.columns.some((c) => c.label.length > (c.width ?? 14)) ? 45 : 20;
  head.eachCell((cell, i) => {
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = solid(HEAD);
    cell.alignment = { vertical: 'middle', horizontal: isNumeric(s.columns[i - 1]) ? 'right' : 'left', wrapText: true, indent: gapBefore(s.columns, i - 1) };
  });
  const firstRow = head.number + 1;
  const plain = s.rows.every((x) => !x.kind || x.kind === 'row' || x.kind === 'muted' || x.kind === 'total' || x.kind === 'heading');

  s.rows.forEach((row, index) => {
    const line = ws.addRow([]);
    s.columns.forEach((c: ReportColumn, i) => {
      const cell = line.getCell(i + 1);
      writeCell(cell, row.cells[c.key], c.type);
      const strong = row.kind === 'total' || row.kind === 'subtotal' || row.kind === 'heading' || row.strong?.includes(c.key);
      cell.font = { name: 'Calibri', size: 11, bold: !!strong, italic: row.kind === 'muted', color: row.kind === 'muted' ? { argb: 'FF6B7280' } : undefined };
      const indent = i === 0 ? row.indent ?? 0 : gapBefore(s.columns, i);
      if (indent) cell.alignment = { ...cell.alignment, indent };
      if (row.kind === 'total') {
        cell.fill = solid('FFF0F1F8');
        cell.border = { top: THIN, bottom: { style: 'double' } };
        // A live SUM, but only when adding up the rows above really gives this total.
        const value = row.cells[c.key];
        if (plain && index === s.rows.length - 1 && index > 0 && (c.type === 'money' || c.type === 'int') && typeof value === 'number') {
          const above = s.rows.slice(0, index).reduce((n, x) => n + (typeof x.cells[c.key] === 'number' ? (x.cells[c.key] as number) : 0), 0);
          const letter = ws.getColumn(i + 1).letter;
          if (above === value) cell.value = { formula: `SUM(${letter}${firstRow}:${letter}${line.number - 1})`, result: c.type === 'money' ? toRupees(value) : value };
        }
      }
    });
  });
  if (!s.rows.length) {
    const row = ws.addRow(['Nothing to show for this period.']);
    row.getCell(1).font = { name: 'Calibri', italic: true, color: { argb: 'FF6B7280' } };
  }
  const lastData = ws.lastRow!.number;
  if (s.notes?.length) {
    ws.addRow([]);
    for (const n of s.notes) {
      const row = ws.addRow([n]);
      row.getCell(1).font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF4E566E' } };
    }
  }
  ws.views = [{ state: 'frozen', ySplit: head.number, showGridLines: false }];
  if (plain && s.rows.length > 3 && !s.rows.some((x) => x.kind === 'heading')) {
    const end = s.rows[s.rows.length - 1].kind === 'total' ? lastData - 1 : lastData;
    ws.autoFilter = { from: { row: head.number, column: 1 }, to: { row: end, column: count } };
  }
  ws.pageSetup = {
    paperSize: 9, orientation: s.landscape ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: `${head.number}:${head.number}`,
    margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 },
  };
  ws.headerFooter.oddFooter = '&L&A&RPage &P of &N';
  return ws;
}

/** "Sales Register: Credit notes", without saying the same thing twice. */
export const sectionTitle = (report: Report, s: ReportSection): string =>
  report.sections.length > 1 && !s.title.startsWith(report.title) ? `${report.title}: ${s.title}` : report.title;

export function reportWorkbook(report: Report, company: Company): ExcelJS.Workbook {
  const wb = newWorkbook(company.name);
  for (const s of report.sections) {
    // GSTR-1 sheets are named after the tables in the GST offline tool.
    addReportSheet(wb, report.id === 'gstr1' ? s.id : s.title, report.sections.length > 1 ? sectionTitle(report, s) : s.title, report.period, s, company);
  }
  return wb;
}
