import { formatDate } from '../dates';
import { money, qtyText, rateText } from '../money';
import type { Company, Voucher } from '../types';
import { VOUCHERS } from '../vouchers';
import { amountInWords } from '../words';
import { esc } from './layouts';
import { printParty } from './model';

const when = (test: unknown, html: string): string => (test ? html : '');

/** Receipts, payments, expenses, transfers, journals, purchase entries and stock adjustments. */
export function voucherHtml(v: Voucher, company: Company, accent = '#2f3ca8'): string {
  const meta = VOUCHERS[v.type];
  const isReceipt = v.type === 'receipt';
  const isMoney = isReceipt || v.type === 'payment';
  const bold = (s: string) => `<b>${esc(s)}</b>`;
  const address = printParty({ name: '', address: company.address, city: company.city, pincode: company.pincode, stateCode: '', gstin: '', phone: '' }).lines.join(' ').replace(/\s+/g, ' ');

  const facts: [string, string][] = [];
  const fact = (label: string, value: string) => { if (value) facts.push([label, value]); };
  if (!isMoney) {
    if (v.type === 'contra') { fact('From', v.accountName); fact('To', v.ledgerName); }
    else if (v.type === 'purchase' || v.type === 'expense') fact(v.type === 'purchase' ? 'Supplier' : 'Paid to', v.partyName);
    fact('GSTIN', v.gstin);
    fact('Bill no.', v.refNo);
    fact('Bill date', formatDate(v.refDate));
    if (v.type !== 'contra') fact('Paid from', v.accountName);
    fact('Payment mode', v.mode);
  }

  let body = '';
  if (isMoney) {
    const how = [v.mode && `by ${bold(v.mode)}`, v.refNo && `reference no. ${bold(v.refNo)}`, v.refDate && `dated ${bold(formatDate(v.refDate))}`].filter(Boolean).join(', ');
    body += `<p class="say">${isReceipt ? 'Received with thanks from' : 'Paid to'} ${bold(v.partyName)} the sum of ${bold(amountInWords(v.amount))}${how ? ` ${how}` : ''}${v.accountName ? `, ${isReceipt ? 'into' : 'from'} ${esc(v.accountName)}` : ''}.</p>`;
    const advance = v.partyId ? v.total - v.allocations.reduce((n, a) => n + a.amount, 0) : 0;
    const rows = v.allocations.map((a) => `<tr><td>${esc(a.againstNumber)}</td><td>${formatDate(a.againstDate)}</td><td class="r">${money(a.amount)}</td></tr>`);
    if (rows.length && advance > 0) rows.push(`<tr><td colspan="2">Advance / on account</td><td class="r">${money(advance)}</td></tr>`);
    if (rows.length) body += `<table><thead><tr><th>Towards bill</th><th>Bill date</th><th class="r">Amount</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
    if (v.tds || v.discount) {
      body += `<table class="sums"><tbody><tr><td>${isReceipt ? 'Amount received' : 'Amount paid'}</td><td class="r">${money(v.amount)}</td></tr>
        ${when(v.tds, `<tr><td>TDS deducted</td><td class="r">${money(v.tds)}</td></tr>`)}${when(v.discount, `<tr><td>Discount</td><td class="r">${money(v.discount)}</td></tr>`)}
        <tr class="total"><td>Total settled</td><td class="r">${money(v.total)}</td></tr></tbody></table>`;
    }
  } else if (v.lines.length) {
    const stock = v.type === 'stock_adjustment';
    const expense = v.type === 'expense';
    const gst = v.cgst + v.sgst + v.igst;
    body += `<table><thead><tr><th style="width:6%">No.</th><th>Particulars</th>${expense ? '' : '<th>HSN/SAC</th><th class="r">Quantity</th><th class="r">Rate</th>'}${stock ? '' : '<th class="r">GST</th>'}<th class="r">Amount</th></tr></thead><tbody>
      ${v.lines.map((l, i) => `<tr data-row><td>${i + 1}</td><td>${bold(l.name)}${when(l.details, `<div class="small">${esc(l.details)}</div>`)}</td>
        ${expense ? '' : `<td>${esc(l.hsn)}</td><td class="r">${qtyText(l.qty)} ${esc(l.unit)}</td><td class="r">${rateText(l.rate)}</td>`}${stock ? '' : `<td class="r">${l.gstRate}%</td>`}<td class="r">${money(stock ? l.amount : l.taxable)}</td></tr>`).join('')}
      </tbody></table>
      ${stock ? '' : `<table class="sums"><tbody>
        ${when(v.docDiscount, `<tr><td>Discount (already taken off above)</td><td class="r">${money(v.docDiscount)}</td></tr>`)}
        <tr><td>Taxable value</td><td class="r">${money(v.taxable)}</td></tr>
        ${when(v.cgst, `<tr><td>CGST</td><td class="r">${money(v.cgst)}</td></tr><tr><td>SGST</td><td class="r">${money(v.sgst)}</td></tr>`)}${when(v.igst, `<tr><td>IGST</td><td class="r">${money(v.igst)}</td></tr>`)}
        ${when(v.reverseCharge && gst, '<tr><td>GST payable by us under reverse charge (not added)</td><td></td></tr>')}
        ${when(v.roundOff, `<tr><td>Round off</td><td class="r">${money(v.roundOff)}</td></tr>`)}
        <tr class="total"><td>Total</td><td class="r">${money(v.total)}</td></tr></tbody></table>`}`;
  }
  if (!isReceipt && v.entries.length) {
    body += `<div class="label">Accounting entry</div><table><thead><tr><th>Account</th><th class="r" style="width:20%">Debit</th><th class="r" style="width:20%">Credit</th></tr></thead><tbody>
      ${v.entries.map((e) => `<tr><td>${e.credit ? '&emsp;To ' : ''}${esc(e.ledgerName)}${when(e.note, `<div class="small">${esc(e.note)}</div>`)}</td><td class="r">${e.debit ? money(e.debit) : ''}</td><td class="r">${e.credit ? money(e.credit) : ''}</td></tr>`).join('')}
      <tr class="total"><td>Total</td><td class="r">${money(v.entries.reduce((n, e) => n + e.debit, 0))}</td><td class="r">${money(v.entries.reduce((n, e) => n + e.credit, 0))}</td></tr></tbody></table>`;
  }

  const signature = company.signature || company.stamp;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(meta.title)} ${esc(v.number)}</title><style>
@page { size: A4; margin: 0 }
* { box-sizing: border-box; margin: 0; padding: 0 }
body { font: 10.5pt/1.45 "Segoe UI", Calibri, Arial, sans-serif; color: #111; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact }
.sheet { position: relative; width: 210mm; min-height: 296.8mm; padding: 12mm; break-after: page }
.sheet:last-child { break-after: auto }
.frame { border: 1px solid #9aa1b1; border-radius: 2mm; padding: 7mm }
header { display: flex; justify-content: space-between; gap: 8mm; padding-bottom: 4mm; border-bottom: 2px solid ${accent} }
header img { height: 14mm; max-width: 50mm; object-fit: contain; display: block; margin-bottom: 1.5mm }
.cname { font-size: 1.35em; font-weight: 700; line-height: 1.25 }
.small { font-size: .88em; color: #444; white-space: pre-line }
h1 { font-size: 1.35em; font-weight: 600; color: ${accent}; text-align: right; line-height: 1.25; white-space: nowrap }
.ids { text-align: right }
.say { font-size: 1.08em; line-height: 1.75; margin: 6mm 0 }
.facts { display: grid; grid-template-columns: 1fr 1fr; gap: 1mm 8mm; margin: 5mm 0 }
.facts span { color: #555; display: inline-block; min-width: 30mm }
table { width: 100%; border-collapse: collapse; margin: 4mm 0 }
th { text-align: left; font-weight: 600; background: #f0f1f6; padding: 1.5mm 2mm; border-bottom: 1px solid #9aa1b1 }
td { padding: 1.4mm 2mm; border-bottom: 1px solid #dfe2ea; vertical-align: top; overflow-wrap: anywhere }
.r { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap }
.total td { font-weight: 700; border-top: 1px solid #555; border-bottom: 0 }
.sums { width: 60%; margin-left: auto } .sums td { border: 0; padding: .8mm 2mm }
.label { font-weight: 600; margin-top: 5mm }
.end { display: flex; justify-content: space-between; align-items: flex-end; gap: 10mm; margin-top: 8mm }
.box { font-size: 1.5em; font-weight: 700; border: 1.5px solid ${accent}; border-radius: 1.5mm; padding: 2mm 5mm; white-space: nowrap }
.sign { text-align: right; min-width: 60mm }
.sign img { height: 20mm; max-width: 55mm; object-fit: contain; display: block; margin: 1mm 0 1mm auto }
.sign .gap { height: 18mm }
.three { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12mm; margin-top: 22mm; text-align: center }
.three div { border-top: 1px solid #777; padding-top: 1mm }
.void { position: absolute; inset: 0; display: flex; justify-content: center; padding-top: 70mm; font: 700 60pt Arial; color: #c1121f; opacity: .16; transform: rotate(-18deg); pointer-events: none }
</style></head><body><main><section class="sheet"><div class="frame">
<header><div>${when(company.logo, `<img src="${esc(company.logo)}" alt="">`)}<div class="cname">${esc(company.name)}</div>
  <div class="small">${esc(address)}</div>
  <div class="small">${esc([company.phone && `Ph: ${company.phone}`, company.gstin && `GSTIN: ${company.gstin}`].filter(Boolean).join('   '))}</div></div>
  <div><h1>${esc(meta.title)}</h1><div class="ids">No. ${bold(v.number)}<br>Date ${bold(formatDate(v.date))}</div></div></header>
${when(facts.length, `<div class="facts">${facts.map(([l, x]) => `<div><span>${esc(l)}</span>${bold(x)}</div>`).join('')}</div>`)}
${body}
${when(!isMoney && v.total > 0, `<p><span class="small">Amount in words</span><br>${bold(amountInWords(v.total))}</p>`)}
${when(v.narration, `<p style="margin-top:3mm"><span class="small">Narration</span><br>${esc(v.narration)}</p>`)}
${isReceipt
    ? `<div class="end"><div class="box">&#8377; ${money(v.amount)}</div><div class="sign">For ${bold(company.name)}${signature ? `<img src="${esc(signature)}" alt="">` : '<div class="gap"></div>'}${bold(company.signatory)}</div></div>
       ${when(v.mode === 'Cheque', '<p class="small" style="margin-top:3mm">Cheque payments are valid once the cheque clears.</p>')}`
    : `${when(v.type === 'payment', `<div class="end"><div class="box">&#8377; ${money(v.amount)}</div></div>`)}<div class="three"><div>Prepared by</div><div>${v.type === 'payment' || v.type === 'expense' ? "Receiver's signature" : 'Checked by'}</div><div>${esc(company.signatory)}</div></div>`}
</div>${when(v.status === 'cancelled', '<div class="void">CANCELLED</div>')}</section></main></body></html>`;
}
