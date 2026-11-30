import type { LayoutId } from '../types';
import { FONTS } from './defaults';
import type { PrintLine, PrintModel, PrintParty } from './model';

export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const when = (test: unknown, html: string): string => (test ? html : '');
const each = <T>(list: T[], f: (x: T, i: number) => string): string => list.map(f).join('');

/** Black or white, whichever reads better on the accent colour. */
export function inkOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.36 ? '#111111' : '#ffffff';
}

/* ------------------------------ Shared parts ------------------------------ */

const details = (l: PrintLine): string => when(l.details, `<div class="details">${esc(l.details)}</div>`);

interface Col { label: string; w: number; cls: string; cell: (l: PrintLine) => string }

function itemColumns(m: PrintModel, style: 'per' | 'plain' | 'tax'): Col[] {
  const cols: Col[] = [
    { label: style === 'plain' ? 'No.' : 'S.<br>No.', w: style === 'plain' ? 6 : 5, cls: 'c', cell: (l) => l.no },
    { label: esc(m.config.itemLabel), w: 0, cls: 'name', cell: (l) => `<b>${esc(l.name)}</b>${details(l)}` },
  ];
  if (m.showHsn) cols.push({ label: 'HSN/SAC', w: style === 'tax' ? 9 : 10, cls: 'c', cell: (l) => esc(l.hsn) });
  cols.push({ label: style === 'tax' ? 'Qty' : 'Quantity', w: style === 'tax' ? 7 : 10, cls: 'c', cell: (l) => `${l.qty} ${esc(l.unit)}` });
  cols.push({ label: 'Rate', w: style === 'tax' ? 10 : 13, cls: 'r', cell: (l) => l.rate });
  if (style === 'per') cols.push({ label: 'Per', w: 7, cls: 'c', cell: (l) => esc(l.unit) });
  if (m.showDiscount) cols.push({ label: 'Disc.', w: style === 'tax' ? 6 : 7, cls: 'r', cell: (l) => l.discount });
  if (style === 'tax') {
    cols.push({ label: 'Taxable', w: 11, cls: 'r', cell: (l) => l.taxable });
    const tax = (rate: string, amount: string) => `<span class="pct">${rate}</span>${amount}`;
    if (m.mode === 'intra') {
      cols.push({ label: 'CGST', w: 10, cls: 'r', cell: (l) => tax(l.half, l.cgst) });
      cols.push({ label: m.sgstLabel, w: 10, cls: 'r', cell: (l) => tax(l.half, l.sgst) });
    } else if (m.mode === 'inter') cols.push({ label: 'IGST', w: 11, cls: 'r', cell: (l) => tax(l.gst, l.igst) });
    cols.push({ label: 'Total', w: 12, cls: 'r', cell: (l) => l.total });
  } else {
    if (m.showGst) cols.push({ label: 'GST', w: 7, cls: 'r', cell: (l) => l.gst });
    cols.push({ label: 'Amount', w: 15, cls: 'r', cell: (l) => l.amount });
  }
  return cols;
}
const colgroup = (cols: Col[]): string => {
  const used = cols.reduce((n, c) => n + c.w, 0);
  return `<colgroup>${each(cols, (c) => `<col style="width:${c.w || 100 - used}%">`)}</colgroup>`;
};
const itemHead = (cols: Col[]): string => `<thead><tr>${each(cols, (c) => `<th class="${c.cls}">${c.label}</th>`)}</tr></thead>`;
const itemRows = (m: PrintModel, cols: Col[]): string =>
  `<tbody>${each(m.lines, (l) => `<tr data-row>${each(cols, (c) => `<td class="${c.cls}">${c.cell(l)}</td>`)}</tr>`)}</tbody>`;

/** Boxed layouts run their column lines to the bottom of the page and put the taxes inside the table. */
function boxedItems(m: PrintModel, style: 'per' | 'tax'): string {
  const cols = itemColumns(m, style);
  const name = 1;
  const qty = cols.findIndex((c) => c.label === 'Quantity' || c.label === 'Qty');
  const last = cols.length - 1;
  const row = (cells: Record<number, string>, cls: string) =>
    `<tr class="${cls}">${each(cols, (c, i) => `<td class="${i === name || i === last ? 'r' : c.cls}">${cells[i] ?? ''}</td>`)}</tr>`;
  let sums = '';
  if (style === 'per') {
    if (m.sums.length) sums += row({ [last]: `<span class="line">${m.subtotal}</span>` }, 'sum sub');
    sums += each(m.sums, (s) => row({ [name]: `<b>${esc(s.label)}</b>`, [last]: s.value }, 'sum'));
  }
  const totals: Record<number, string> = { [name]: 'Total', [qty]: esc(m.totalQty), [last]: style === 'per' ? `&#8377; ${m.total}` : '' };
  if (style === 'tax') {
    cols.forEach((c, i) => {
      if (c.label === 'Taxable') totals[i] = m.taxableTotal;
      if (c.label === 'CGST') totals[i] = m.taxTotals.cgst;
      if (c.label === m.sgstLabel) totals[i] = m.taxTotals.sgst;
      if (c.label === 'IGST') totals[i] = m.taxTotals.igst;
      if (c.label === 'Total') totals[i] = sumOf(m);
    });
  }
  return `<table class="items">${colgroup(cols)}${itemHead(cols)}${itemRows(m, cols)}
    <tbody><tr class="filler" data-filler>${each(cols, () => '<td></td>')}</tr></tbody>
    <tbody data-on="last">${sums}${row(totals, 'total')}</tbody>
    <tbody data-on="notlast"><tr class="more"><td colspan="${cols.length}" class="r">Continued on the next page</td></tr></tbody>
  </table>`;
}
/** Taxable value plus tax, before round-off. */
const sumOf = (m: PrintModel): string =>
  new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format((m.totals.taxable + m.totals.tax) / 100);

function taxTable(m: PrintModel): string {
  if (!m.taxRows.length) return '';
  const intra = m.mode === 'intra';
  const t = m.taxTotals;
  return `<table class="tax">
    <colgroup>${intra ? '<col style="width:20%"><col style="width:18%"><col style="width:9%"><col style="width:15%"><col style="width:9%"><col style="width:15%"><col style="width:14%">'
    : '<col style="width:28%"><col style="width:24%"><col style="width:12%"><col style="width:20%"><col style="width:16%">'}</colgroup>
    <thead><tr><th rowspan="2">HSN/SAC</th><th rowspan="2">Taxable Value</th>
      ${intra ? `<th colspan="2">CGST</th><th colspan="2">${m.sgstLabel}</th>` : '<th colspan="2">IGST</th>'}<th rowspan="2">Total Tax</th></tr>
      <tr>${intra ? '<th>Rate</th><th>Amount</th>' : ''}<th>Rate</th><th>Amount</th></tr></thead>
    <tbody>${each(m.taxRows, (r) => `<tr><td class="c">${esc(r.hsn)}</td><td class="r">${r.taxable}</td>${intra
    ? `<td class="r">${r.cgstRate}</td><td class="r">${r.cgst}</td><td class="r">${r.sgstRate}</td><td class="r">${r.sgst}</td>`
    : `<td class="r">${r.igstRate}</td><td class="r">${r.igst}</td>`}<td class="r">${r.total}</td></tr>`)}
      <tr class="total"><td class="c">Total</td><td class="r">${m.taxableTotal}</td>${intra
    ? `<td></td><td class="r">${t.cgst}</td><td></td><td class="r">${t.sgst}</td>` : `<td></td><td class="r">${t.igst}</td>`}<td class="r">${t.tax}</td></tr></tbody>
  </table>`;
}

const partyBody = (p: PrintParty): string => `
  <div class="pname">${esc(p.name)}</div>
  ${each(p.lines, (l) => `<div>${esc(l)}</div>`)}
  ${when(p.gstin, `<div class="gstin">GSTIN: ${esc(p.gstin)}</div>`)}
  ${when(p.state, `<div>State: ${esc(p.state)}</div>`)}
  ${when(p.phone, `<div>Ph: ${esc(p.phone)}</div>`)}`;

const bankBlock = (m: PrintModel): string => when(m.bank.length, `<div class="bank"><div class="label">Bank Details</div>
  <table class="kv"><tbody>${each(m.bank, (b) => `<tr><td>${esc(b.label)}</td><td><b>${esc(b.value)}</b></td></tr>`)}</tbody></table></div>`);
const upiBlock = (m: PrintModel): string => (m.upi ? `<div class="upi">${m.upi.svg}<div>Scan to pay by UPI<br><b>${esc(m.upi.id)}</b></div></div>` : '');
const textBlock = (label: string, lines: string[]): string =>
  when(lines.length, `<div class="text"><div class="label">${label}</div>${each(lines, (l) => `<div>${esc(l)}</div>`)}</div>`);
const statutory = (m: PrintModel): string => each(m.statutory, (s) => `<div class="statutory">${esc(s)}</div>`);

const signBlock = (m: PrintModel): string => `<div class="sign">
  <div class="for">For <b>${esc(m.seller.name)}</b></div>
  <div class="marks${m.stamp && m.signature ? ' both' : ''}">
    ${m.digital ? `<div class="digital">Digitally signed by<br><b>${esc(m.digital.name)}</b><br>${esc(m.digital.at)}</div>` : ''}${when(m.stamp, `<img class="stamp" src="${esc(m.stamp)}" alt="">`)}${when(m.signature, `<img class="signature" src="${esc(m.signature)}" alt="">`)}
  </div>
  <div class="who">${esc(m.signatory)}</div></div>`;

const footBlock = (m: PrintModel): string => `<div class="foot" data-foot>
  ${when(m.jurisdiction, `<div>${esc(m.jurisdiction)}</div>`)}<div>${esc(m.footer)}</div><div class="pageno" data-page></div></div>`;

const continued = (m: PrintModel): string =>
  `<div class="cont" data-on="cont"><b>${esc(m.seller.name)}</b><span>${esc(m.title)} ${esc(m.number)}, ${m.date} (continued)</span></div>`;

const totalsBox = (m: PrintModel): string => `<table class="sums"><tbody>
  <tr><td>Subtotal</td><td class="r">${m.subtotal}</td></tr>
  ${each(m.sums, (s) => `<tr><td>${esc(s.label)}</td><td class="r">${s.value}</td></tr>`)}
  <tr class="grand"><td>Total</td><td class="r">&#8377; ${m.total}</td></tr></tbody></table>`;

const sellerIds = (m: PrintModel): string => [
  m.seller.gstin && `GSTIN: <b>${esc(m.seller.gstin)}</b>`, !m.seller.gstin && m.seller.pan && `PAN: ${esc(m.seller.pan)}`, m.seller.udyam && `Udyam: ${esc(m.seller.udyam)}`,
].filter(Boolean).join(' &nbsp;|&nbsp; ');
const sellerContact = (m: PrintModel): string => [m.seller.phone && `Ph: ${esc(m.seller.phone)}`, ...m.seller.contact.map(esc)].filter(Boolean).join(' &nbsp;|&nbsp; ');

/* ------------------------------ Layouts ------------------------------ */

/** Classic and GST Detailed: one bordered frame, as on the reference invoice. */
function boxed(m: PrintModel, style: 'per' | 'tax', topSpace = 0): string {
  const cells = [{ label: m.numberLabel, value: m.number }, { label: 'Dated', value: m.date }, ...m.refs];
  const letterhead = topSpace > 0;
  const perRow = letterhead ? Math.min(4, cells.length) : 2;
  // Blank cells complete the last row of the grid.
  while (cells.length % perRow) cells.push({ label: '', value: '' });
  const lastRow = Math.floor((cells.length - 1) / perRow);
  const meta = each(cells, (c, i) => `<div class="cell${Math.floor(i / perRow) === lastRow ? ' end' : ''}${(i + 1) % perRow ? '' : ' edge'}"><span>${esc(c.label)}</span><b>${esc(c.value)}</b></div>`);
  const seller = letterhead ? '' : `${when(m.seller.logo, `<img class="logo" src="${esc(m.seller.logo)}" alt="">`)}
      <div class="pname">${esc(m.seller.name)}</div>${when(m.seller.tagline, `<div class="tagline">${esc(m.seller.tagline)}</div>`)}
      ${each(m.seller.lines, (l) => `<div>${esc(l)}</div>`)}
      ${when(m.seller.phone, `<div>PH: ${esc(m.seller.phone)}</div>`)}${each(m.seller.contact, (l) => `<div>${esc(l)}</div>`)}
      ${when(m.seller.gstin, `<div class="gstin gap">GSTIN/UIN: ${esc(m.seller.gstin)}</div>`)}
      ${when(m.seller.state && !m.seller.gstin, `<div>State: ${esc(m.seller.state)}</div>`)}
      ${when(m.seller.udyam, `<div>Udyam: ${esc(m.seller.udyam)}</div>`)}`;
  const parties = `<div class="parties${m.shipTo ? '' : ' one'}${letterhead ? ' short' : ''}">
        <div><div class="ph">${esc(m.billToLabel)}</div><div class="pb">${partyBody(m.billTo)}</div></div>
        ${m.shipTo ? `<div><div class="ph c">${esc(m.shipToLabel)}</div><div class="pb">${partyBody(m.shipTo)}</div></div>` : ''}
      </div>`;
  return `<section class="sheet" data-sheet>
    <div class="flow" data-flow>
      ${when(letterhead, `<div data-on="first" style="height:${topSpace}mm"></div>`)}
      <div class="copy">${esc(m.copyLabel)}</div>
      <h1>${esc(m.title)}</h1>
      ${letterhead && m.seller.gstin ? `<div class="ids" data-on="first">GSTIN/UIN: <b>${esc(m.seller.gstin)}</b></div>` : ''}
      <div class="frame">
        <div data-on="first">
          ${letterhead ? `<div class="meta strip" style="grid-template-columns:repeat(${perRow},1fr)">${meta}</div>`
            : `<div class="top"><div class="seller">${seller}</div><div class="meta">${meta}</div></div>`}
          ${parties}
        </div>
        ${continued(m)}
        ${boxedItems(m, style)}
        <div data-on="last">
          ${style === 'tax' ? `<div class="after"><div></div>${totalsBox(m)}</div>` : ''}
          <div class="words"><div><span>Amount chargeable (in words):</span><i>E. &amp; O.E</i></div><b>${esc(m.words)}</b></div>
          ${when(m.taxRows.length, `<div class="taxwrap">${taxTable(m)}</div>`)}
          ${m.bank.length || m.upi || m.notes.length || m.statutory.length ? `<div class="pay"><div>${statutory(m)}${textBlock('Remarks', m.notes)}${bankBlock(m)}</div>${upiBlock(m)}</div>` : ''}
          <div class="end-row"><div>${textBlock('Declaration', m.declaration ? [m.declaration] : [])}${textBlock('Terms &amp; Conditions', m.terms)}</div>${signBlock(m)}</div>
        </div>
      </div>
    </div>${footBlock(m)}
  </section>`;
}

/** The open layouts share one structure. Their looks come from CSS. */
function open(m: PrintModel, kind: 'modern' | 'executive' | 'minimal'): string {
  const cols = itemColumns(m, 'plain');
  const heading = `<div class="doc"><h1>${esc(m.title)}</h1>${when(m.copyLabel, `<div class="copy">${esc(m.copyLabel)}</div>`)}</div>`;
  const brand = `<div class="brand">${when(m.seller.logo, `<div class="logo-box"><img class="logo" src="${esc(m.seller.logo)}" alt=""></div>`)}
    <div><div class="cname">${esc(m.seller.name)}</div>${when(m.seller.tagline, `<div class="tagline">${esc(m.seller.tagline)}</div>`)}
      <div class="caddr">${each(m.seller.lines, (l, i) => `${i ? (m.seller.lines[i - 1].endsWith(',') ? ' ' : ', ') : ''}${esc(l.replace(/[,.]$/, (p) => (i === m.seller.lines.length - 1 ? '' : p)))}`)}</div>
      ${when(sellerContact(m), `<div class="caddr">${sellerContact(m)}</div>`)}${when(sellerIds(m), `<div class="caddr">${sellerIds(m)}</div>`)}</div></div>`;
  const metaRows = [{ label: m.numberLabel, value: m.number }, { label: 'Date', value: m.date }, ...m.refs];
  return `<section class="sheet" data-sheet>
    <div class="flow" data-flow>
      <div data-on="first">
        <header class="band">${brand}${heading}</header>
        <div class="info">
          <div class="card"><div class="label">${esc(m.billToLabel)}</div>${partyBody(m.billTo)}</div>
          ${m.shipTo ? `<div class="card"><div class="label">${esc(m.shipToLabel)}</div>${partyBody(m.shipTo)}</div>` : ''}
          <div class="card metas"><table class="kv"><tbody>${each(metaRows, (r) => `<tr><td>${esc(r.label)}</td><td><b>${esc(r.value)}</b></td></tr>`)}</tbody></table></div>
        </div>
      </div>
      ${continued(m)}
      <table class="items">${colgroup(cols)}${itemHead(cols)}${itemRows(m, cols)}</table>
      <div class="more r" data-on="notlast">Continued on the next page</div>
      <div data-on="last">
        <div class="after">
          <div class="left">
            <div class="words"><span class="label">Amount in words</span><b>${esc(m.words)}</b></div>
            ${statutory(m)}${textBlock('Remarks', m.notes)}
          </div>
          ${totalsBox(m)}
        </div>
        ${taxTable(m)}
      </div>
      <div data-filler></div>
      <div class="bottom" data-on="last">
        <div class="paycol">${bankBlock(m)}${upiBlock(m)}</div>
        <div class="termcol">${textBlock('Terms &amp; Conditions', m.terms)}${textBlock('Declaration', m.declaration ? [m.declaration] : [])}</div>
        ${signBlock(m)}
      </div>
      ${kind === 'executive' ? '<div class="rule" data-on="last"></div>' : ''}
    </div>${footBlock(m)}
  </section>`;
}

/* ------------------------------ Styles ------------------------------ */

function baseCss(m: PrintModel): string {
  const c = m.config;
  return `
@page { size: A4; margin: 0 }
* { box-sizing: border-box; margin: 0; padding: 0 }
html, body { background: #fff }
body {
  --accent: ${c.accent}; --on: ${inkOn(c.accent)}; --soft: color-mix(in srgb, ${c.accent} 7%, #fff); --line: color-mix(in srgb, ${c.accent} 28%, #cfd3da);
  font-family: ${FONTS[c.font].css}; font-size: ${(10 * c.scale).toFixed(2)}pt; line-height: 1.34; color: #111;
  -webkit-print-color-adjust: exact; print-color-adjust: exact;
}
.sheet { position: relative; width: 210mm; height: 296.8mm; padding: 9mm 9mm 6mm; display: flex; flex-direction: column; overflow: hidden; background: #fff; break-after: page }
.sheet:last-child { break-after: auto }
.flow { flex: none; display: flow-root }
table { border-collapse: collapse; width: 100%; table-layout: fixed }
td, th { vertical-align: top; overflow-wrap: anywhere; text-align: left; font-weight: inherit }
.r { text-align: right !important; font-variant-numeric: tabular-nums }
.c { text-align: center !important }
img { display: block }
.logo { height: ${c.logoHeight}mm; max-width: 78mm; object-fit: contain; object-position: left center }
.details { font-size: .88em; color: #333; white-space: pre-line; font-weight: 400 }
.pname { font-weight: 700 }
.gstin { font-weight: 700 }
.kv { width: auto; table-layout: auto }
.kv td { padding: .25mm 2.5mm .25mm 0 }
.kv td:first-child { white-space: nowrap; color: #444 }
.more { font-style: italic; font-size: .9em; padding: 1.5mm 0 }
.foot { margin-top: auto; padding-top: 1.6mm; text-align: center; font-size: .86em; color: #333; flex: none }
.foot .pageno:empty { display: none }
.upi { display: flex; align-items: center; gap: 2.5mm; font-size: .84em; line-height: 1.3 }
.upi svg { width: 21mm; height: 21mm; flex: none }
.statutory { font-weight: 700; font-size: .88em; margin-bottom: 1mm }
.sign { text-align: right; display: flex; flex-direction: column; min-height: 31mm }
.sign .marks { flex: 1; display: flex; justify-content: flex-end; align-items: center; min-height: 20mm; position: relative; padding: .8mm 0 }
.sign .marks img { max-height: 22mm; max-width: 58mm; object-fit: contain }
.sign .marks.both .stamp { margin-right: -12mm }
.sign .who { font-weight: 700 }
.digital { font-size: .8em; line-height: 1.3; text-align: left; border: 1px solid #9aa1b1; border-radius: 1mm; padding: 1mm 1.6mm; margin-right: 2mm; max-width: 44mm }
.void { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none }
.void span { font: 700 64pt Arial, sans-serif; color: #c1121f; opacity: .16; transform: rotate(-32deg); letter-spacing: .08em }
`;
}

const BOXED_CSS = `
h1 { font-size: 1.35em; text-align: center; line-height: 1.2; margin-bottom: .8mm }
.copy { text-align: right; font-size: .88em; min-height: 1.35em }
.ids { text-align: center; margin-bottom: 1mm }
.frame { border: 1.5px solid var(--accent) }
.frame table { border-style: hidden }
.top { display: grid; grid-template-columns: 44.5% 55.5%; border-bottom: 1px solid var(--accent) }
.seller { padding: 1.2mm 1.5mm; border-right: 1px solid var(--accent); display: flex; flex-direction: column }
.seller .logo { margin-bottom: 1.2mm }
.seller .pname { font-size: 1.16em }
.seller .gap { margin-top: auto; padding-top: 2.4mm }
.meta { display: grid; grid-template-columns: 54% 46%; grid-auto-rows: minmax(11.4mm, 1fr) }
.cell { padding: .7mm 1.5mm; border-right: 1px solid var(--accent); border-bottom: 1px solid var(--accent) }
.cell span { display: block; font-size: .9em; line-height: 1.25 }
.cell b { overflow-wrap: anywhere }
.cell.edge { border-right: 0 } .cell.end { border-bottom: 0 }
.meta.strip { grid-auto-rows: auto; border-bottom: 1px solid var(--accent) } .meta.strip .cell { min-height: 10mm }
.parties { display: grid; grid-template-columns: 44.5% 55.5%; border-bottom: 1px solid var(--accent) }
.parties.one { grid-template-columns: 1fr }
.parties > div + div { border-left: 1px solid var(--accent) }
.ph { font-weight: 700; padding: .5mm 1.5mm; border-bottom: 1px solid var(--accent) }
.pb { padding: 1.8mm 1.5mm; min-height: 31mm } .parties.short .pb { min-height: 0; padding: 1.2mm 1.5mm }
.pb .pname { font-size: 1.04em }
.cont { display: flex; justify-content: space-between; gap: 4mm; padding: 1.4mm 1.5mm; border-bottom: 1px solid var(--accent) }
.items th { font-weight: 700; text-align: center !important; vertical-align: middle; border: 1px solid var(--accent); padding: 1mm .8mm; line-height: 1.2 }
.items td { border-left: 1px solid var(--accent); border-right: 1px solid var(--accent); padding: 1mm 1.5mm }
.items .sum td { padding: .35mm 1.5mm }
.items .sub .line { display: inline-block; border-top: 1px solid #777; padding: .4mm 0 0 3mm }
.items .filler td { padding: 0 }
.items .total td, .items .more td { border: 1px solid var(--accent); font-weight: 700; padding: .9mm 1.5mm }
.items .total td:nth-child(2) { text-align: center !important }
.words { padding: .8mm 1.5mm 1.2mm; border-top: 1px solid var(--accent) }
.after + .words { border-top: 0 }
.taxwrap { border-top: 1px solid var(--accent) }
.words > div { display: flex; justify-content: space-between; font-size: .92em }
.frame .tax th, .frame .tax td { border: 1px solid var(--accent); padding: .6mm 1.5mm }
.tax th { text-align: center; vertical-align: middle; font-size: .94em }
.tax .total td { font-weight: 700 }
.pay { display: flex; justify-content: space-between; gap: 5mm; align-items: center; padding: 2mm 1.5mm; border-top: 1px solid var(--accent) }
.pay .label { font-weight: 700 } .pay .bank .label { text-transform: uppercase }
.pay .text { margin-bottom: 1.5mm }
.end-row { display: grid; grid-template-columns: 50% 50%; border-top: 1px solid var(--accent) }
.end-row > div { padding: 1.2mm 1.5mm }
.end-row .sign { border-left: 1px solid var(--accent) }
.end-row .text { font-size: .9em; line-height: 1.3 } .end-row .text + .text { margin-top: 1.5mm }
.end-row .label { text-decoration: underline }
`;

const CSS: Record<LayoutId, string> = {
  classic: BOXED_CSS,
  letterhead: BOXED_CSS,
  detailed: `${BOXED_CSS}
h1 { color: var(--accent); text-transform: uppercase; letter-spacing: .06em }
.frame { border-color: var(--accent) }
.items { font-size: .86em }
.items th, .tax th, .ph { background: var(--soft) }
.items tr[data-row] td { border-bottom: 1px solid #d8dce2 }
.items td, .items th { padding-left: 1mm; padding-right: 1mm }
.items .pct { display: block; color: #555; font-size: .9em; line-height: 1.15 }
.seller .pname { color: var(--accent) }
.after { display: grid; grid-template-columns: 58% 42%; border-top: 1px solid var(--accent); border-bottom: 1px solid var(--accent) }
.after .sums { border-left: 1px solid var(--accent) }
.after .sums td { padding: .45mm 1.5mm }
.after .grand td { background: var(--accent); color: var(--on); font-weight: 700; padding: 1mm 1.5mm }
.tax { font-size: .92em }
`,
  modern: `
.sheet { padding-top: 12mm }
.sheet::before { content: ""; position: absolute; inset: 0 0 auto; height: 4mm; background: var(--accent) }
.band { display: flex; justify-content: space-between; gap: 8mm; align-items: flex-start; padding-bottom: 5mm }
.brand { display: flex; gap: 4mm; align-items: center; min-width: 0 }
.brand .logo { max-width: 46mm }
.cname { font-size: 1.75em; font-weight: 700; line-height: 1.12; color: var(--accent); letter-spacing: -.01em }
.tagline { font-size: 1em; color: #333 }
.caddr { font-size: .88em; color: #333; margin-top: .5mm; text-wrap: balance }
.doc { text-align: right; flex: none }
.doc h1 { font-size: 1.75em; line-height: 1.12; font-weight: 600 }
.doc .copy { font-size: .74em; color: #444; margin-top: 1mm }
.info { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 3mm; margin-bottom: 5mm }
.card { background: var(--soft); border-radius: 2mm; padding: 2.6mm 3mm; font-size: .94em; min-width: 0 }
.card .pname { font-size: 1.08em }
.label { font-size: .82em; font-weight: 700; color: var(--accent); margin-bottom: .8mm }
.metas .kv { width: 100% } .metas .kv td:last-child { text-align: right; overflow-wrap: anywhere } .metas .kv td { padding-right: 0 } .metas .kv td:first-child { padding-right: 2mm; white-space: normal }
.cont { display: flex; justify-content: space-between; padding-bottom: 3mm }
.items th { background: var(--accent); color: var(--on); font-weight: 600; font-size: .9em; padding: 1.9mm 2mm; vertical-align: middle; line-height: 1.15 }
.items, .sums { border-collapse: separate; border-spacing: 0 }
.items th:not(:last-child), .sums .grand td:first-child { box-shadow: 1mm 0 0 var(--accent) }
.items th:first-child { border-radius: 1.6mm 0 0 1.6mm } .items th:last-child { border-radius: 0 1.6mm 1.6mm 0 }
.items td { padding: 2mm; border-bottom: 1px solid #e2e5ec }
.after { display: grid; grid-template-columns: 1fr 74mm; gap: 8mm; margin-top: 3.5mm }
.after .words b { display: block; font-size: 1.04em }
.after .text, .after .statutory { margin-top: 2.5mm; font-size: .94em }
.sums td { padding: .9mm 2.5mm }
.sums .grand td { background: var(--accent); color: var(--on); font-weight: 700; font-size: 1.28em; padding: 2mm 2.5mm }
.sums .grand td:first-child { border-radius: 1.6mm 0 0 1.6mm } .sums .grand td:last-child { border-radius: 0 1.6mm 1.6mm 0 }
.sums td:first-child { width: 42% }
.tax { margin-top: 5mm; font-size: .86em }
.tax th { background: var(--soft); text-align: center; vertical-align: middle; font-weight: 600 }
.tax th, .tax td { padding: .9mm 1.6mm; border-bottom: 1px solid #e2e5ec }
.tax .total td { font-weight: 700 }
.bottom { display: grid; grid-template-columns: 1fr 1fr 58mm; gap: 6mm; border-top: 1px solid var(--line); padding-top: 3.5mm; font-size: .9em }
.bottom .text + .text, .paycol > * + * { margin-top: 2.5mm }
.bottom .kv td { padding-right: 2mm }
`,
  executive: `
.band { margin: -9mm -9mm 6mm; padding: 9mm 11mm 8mm; background: var(--accent); color: var(--on); display: flex; justify-content: space-between; gap: 8mm; align-items: center }
.brand { display: flex; gap: 5mm; align-items: center; min-width: 0 }
.logo-box { background: #fff; border-radius: 1.5mm; padding: 1.8mm; flex: none }
.logo-box .logo { max-width: 42mm }
.cname { font-size: 1.75em; font-weight: 700; line-height: 1.15 }
.tagline { font-style: italic; opacity: .9 }
.caddr { font-size: .86em; opacity: .92; margin-top: .6mm; text-wrap: balance }
.doc { text-align: right; flex: none }
.doc h1 { font-size: 1.9em; font-weight: 400; line-height: 1.15 }
.doc .copy { font-size: .74em; opacity: .9; margin-top: 1mm }
.info { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; margin-bottom: 6mm }
.card { padding: 0 4mm; font-size: .95em; min-width: 0 } .card:first-child { padding-left: 0 } .card:last-child { padding-right: 0 }
.card + .card { border-left: 1px solid var(--line) }
.card .pname { font-size: 1.1em }
.label { font-size: .88em; font-weight: 700; color: var(--accent); margin-bottom: 1mm }
.metas .kv { width: 100% } .metas .kv td:last-child { text-align: right } .metas .kv td { padding-right: 0; padding-bottom: .6mm } .metas .kv td:first-child { padding-right: 2mm; white-space: normal }
.cont { display: flex; justify-content: space-between; padding-bottom: 3mm }
.items { border-top: 2px solid var(--accent); border-bottom: 2px solid var(--accent) }
.items th { font-weight: 700; padding: 1.8mm 2mm; border-bottom: 1px solid var(--accent); vertical-align: middle; line-height: 1.15 }
.items td { padding: 2mm; border-bottom: 1px solid #e0e2e8 }
.items tr:last-child td { border-bottom: 0 }
.after { display: grid; grid-template-columns: 1fr 76mm; gap: 8mm; margin-top: 4mm }
.after .words b { display: block; font-size: 1.05em }
.after .text, .after .statutory { margin-top: 2.5mm }
.sums td { padding: .9mm 2mm }
.sums .grand td { border-top: 2px solid var(--accent); border-bottom: 2px solid var(--accent); font-weight: 700; font-size: 1.28em; padding: 1.8mm 2mm; color: var(--accent) }
.sums td:first-child { width: 42% }
.tax { margin-top: 5mm; font-size: .86em }
.tax th { text-align: center; vertical-align: middle; font-weight: 700; background: var(--soft) }
.tax th, .tax td { padding: .9mm 1.6mm; border: 1px solid var(--line) }
.tax .total td { font-weight: 700 }
.bottom { display: grid; grid-template-columns: 1fr 1fr 58mm; gap: 6mm; padding: 3mm 0; font-size: .9em }
.bottom .text + .text, .paycol > * + * { margin-top: 2.5mm }
.rule { height: 1.2mm; background: var(--accent); margin-top: 1mm }
`,
  minimal: `
.sheet { padding: 14mm 14mm 8mm }
.band { display: flex; justify-content: space-between; gap: 10mm; align-items: flex-start; padding-bottom: 7mm }
.brand { display: flex; gap: 4mm; align-items: flex-start; min-width: 0 }
.brand .logo { max-width: 42mm }
.cname { font-size: 1.4em; font-weight: 600; line-height: 1.2 }
.tagline { color: #444 }
.caddr { font-size: .88em; color: #444; margin-top: .4mm; text-wrap: balance }
.doc { text-align: right; flex: none }
.doc h1 { font-size: 1.4em; font-weight: 600; line-height: 1.2; color: var(--accent) }
.doc .copy { font-size: .74em; color: #555; margin-top: .8mm }
.info { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 7mm; border-top: 1px solid #222; padding-top: 3.5mm; margin-bottom: 7mm }
.card { font-size: .94em; min-width: 0 }
.label { font-size: .86em; color: #555; margin-bottom: .6mm }
.pname, .gstin { font-weight: 600 }
.metas .kv { width: 100% } .metas .kv td:last-child { text-align: right } .metas .kv td { padding-right: 0 } .metas .kv td:first-child { padding-right: 2mm; white-space: normal } .metas b { font-weight: 600 }
.cont { display: flex; justify-content: space-between; padding-bottom: 3mm; border-bottom: 1px solid #222 }
.items { border-top: 1px solid #222; border-bottom: 1px solid #222 }
.items th { color: #444; font-size: .88em; padding: 1.8mm 1.5mm; border-bottom: 1px solid #bbb; vertical-align: middle; line-height: 1.15 }
.items td { padding: 2mm 1.5mm; border-bottom: 1px solid #e4e4e4 }
.items td b { font-weight: 600 }
.items td:first-child, .items th:first-child { padding-left: 0; text-align: left !important } .items td:last-child, .items th:last-child { padding-right: 0 }
.items tr:last-child td { border-bottom: 0 }
.after { display: grid; grid-template-columns: 1fr 70mm; gap: 9mm; margin-top: 4mm }
.after .words b { display: block; font-weight: 600 }
.after .text, .after .statutory { margin-top: 2.5mm }
.sums td { padding: .8mm 0 } .sums td:first-child { width: 42% }
.sums .grand td { border-top: 1px solid #222; font-weight: 700; font-size: 1.28em; padding-top: 1.8mm }
.tax { margin-top: 5mm; font-size: .86em }
.tax th { color: #444; text-align: center; vertical-align: middle }
.tax th, .tax td { padding: .8mm 1.5mm; border-bottom: 1px solid #ddd }
.tax .total td { font-weight: 600 }
.bottom { display: grid; grid-template-columns: 1fr 1fr 54mm; gap: 7mm; border-top: 1px solid #bbb; padding-top: 3.5mm; font-size: .9em }
.bottom .text + .text, .paycol > * + * { margin-top: 2.5mm }
.kv b, .sign .who, .sign b { font-weight: 600 }
`,
};

export function renderSheet(layout: LayoutId, m: PrintModel): string {
  const html = layout === 'modern' || layout === 'executive' || layout === 'minimal' ? open(m, layout)
    : layout === 'detailed' ? boxed(m, 'tax')
    : layout === 'letterhead' ? boxed(m, 'per', Math.max(1, m.config.letterheadSpace - 9))
    : boxed(m, 'per');
  return m.cancelled ? html.replace('</section>', '<div class="void"><span>CANCELLED</span></div></section>') : html;
}

/** A complete HTML page holding one or more documents that share a template. */
export function renderDocument(layout: LayoutId, models: PrintModel[], title: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>${baseCss(models[0])}${CSS[layout]}</style></head><body class="${layout}"><main>${models.map((m) => renderSheet(layout, m)).join('')}</main></body></html>`;
}
