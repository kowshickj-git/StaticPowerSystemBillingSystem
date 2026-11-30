import { formatDate } from '../dates';
import { inr, money, qtyText, rateText } from '../money';
import type { Cell, ColType, Company, Report, ReportSection } from '../types';
import { esc } from './layouts';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** How a report value is written on screen, in PDFs and in CSV files. */
export function cellText(value: Cell | undefined, type: ColType = 'text'): string {
  if (value === null || value === undefined || value === '') return '';
  switch (type) {
    case 'money': return money(Number(value));
    case 'balance': { const n = Number(value); return n === 0 ? '0.00' : `${money(Math.abs(n))} ${n > 0 ? 'Dr' : 'Cr'}`; }
    case 'qty': return qtyText(Number(value));
    case 'rate': return rateText(Number(value));
    case 'int': return Number(value).toLocaleString('en-IN');
    case 'pct': return `${value}%`;
    case 'date': return formatDate(String(value));
    case 'gstdate': { const [y, m, d] = String(value).split('-'); return `${d}-${MONTHS[Number(m) - 1]}-${y}`; }
    default: return String(value);
  }
}
export const isNumeric = (type: ColType = 'text'): boolean => !['text', 'date', 'gstdate'].includes(type);

function sectionHtml(s: ReportSection, showTitle: boolean): string {
  const width = s.columns.reduce((n, c) => n + (c.width ?? 14), 0);
  return `<section>
    ${showTitle ? `<h2>${esc(s.title)}</h2>` : ''}
    ${s.figures?.length ? `<div class="figures">${s.figures.map((f) => `<div><span>${esc(f.label)}</span><b>${esc(f.plain ?? inr(f.value))}</b></div>`).join('')}</div>` : ''}
    ${s.rows.length ? `<table><colgroup>${s.columns.map((c) => `<col style="width:${(((c.width ?? 14) / width) * 100).toFixed(2)}%">`).join('')}</colgroup>
      <thead><tr>${s.columns.map((c) => `<th${isNumeric(c.type) ? ' class="r"' : ''}>${esc(c.label)}</th>`).join('')}</tr></thead>
      <tbody>${s.rows.map((r) => `<tr class="${r.kind ?? 'row'}">${s.columns.map((c, i) => {
    const cls = [isNumeric(c.type) ? 'r' : '', r.strong?.includes(c.key) ? 'b' : ''].filter(Boolean).join(' ');
    const pad = i === 0 && r.indent ? ` style="padding-left:${2 + r.indent * 4}mm"` : '';
    return `<td${cls ? ` class="${cls}"` : ''}${pad}>${esc(cellText(r.cells[c.key], c.type))}</td>`;
  }).join('')}</tr>`).join('')}</tbody></table>` : '<p class="none">Nothing to show for this period.</p>'}
    ${s.notes?.length ? `<ul>${s.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
  </section>`;
}

/** One or more reports as a printable page. Page margins and page numbers are added when it becomes a PDF. */
export function reportHtml(reports: Report[], company: Company, landscape: boolean): string {
  const wide = reports.some((r) => r.sections.some((s) => s.columns.length > 10));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(reports[0].title)}</title><style>
@page { size: A4 ${landscape ? 'landscape' : 'portrait'} }
* { box-sizing: border-box; margin: 0; padding: 0 }
body { font: ${wide ? '7.4pt' : '8.6pt'}/1.4 "Segoe UI", Calibri, Arial, sans-serif; color: #111; -webkit-print-color-adjust: exact; print-color-adjust: exact }
article + article { break-before: page }
header { display: flex; justify-content: space-between; align-items: flex-end; gap: 8mm; border-bottom: 1.5px solid #222; padding-bottom: 2mm; margin-bottom: 4mm }
.cname { font-weight: 700; font-size: 13pt; line-height: 1.25 }
.sub { color: #444; font-size: 8.4pt }
h1 { font-size: 13pt; font-weight: 600; text-align: right; line-height: 1.25 }
h1 + .sub { text-align: right }
h2 { font-size: 10.5pt; font-weight: 600; margin: 5mm 0 2mm; break-after: avoid }
section:first-of-type h2 { margin-top: 0 }
.figures { display: flex; flex-wrap: wrap; gap: 2mm 10mm; margin-bottom: 3mm; break-after: avoid }
.figures span { display: block; color: #555; font-size: 7.8pt } .figures b { font-size: 10.5pt; font-weight: 600 }
table { width: 100%; border-collapse: collapse; table-layout: fixed }
thead { display: table-header-group }
tr { break-inside: avoid }
th { text-align: left; font-weight: 600; background: #eceef4; border-bottom: 1px solid #888; padding: 1.2mm 1.4mm; vertical-align: bottom }
td { padding: .9mm 1.4mm; border-bottom: 1px solid #e2e4ea; vertical-align: top; overflow-wrap: anywhere; white-space: pre-line }
.r { text-align: right; font-variant-numeric: tabular-nums; overflow-wrap: normal }
.b, .subtotal td, .heading td { font-weight: 600 }
.heading td { padding-top: 2mm; break-after: avoid }
.total td { font-weight: 700; border-top: 1px solid #333; border-bottom: 1.5px solid #333; background: #f6f7fa }
.muted td { color: #666; font-style: italic }
ul { margin: 2mm 0 0 4mm; color: #444; font-size: 7.8pt }
.none { color: #555; padding: 2mm 0 }
</style></head><body><main>${reports.map((r) => `<article>
<header><div><div class="cname">${esc(company.name)}</div><div class="sub">${esc([company.city, company.gstin && `GSTIN ${company.gstin}`].filter(Boolean).join('   '))}</div></div>
<div><h1>${esc(r.title)}</h1><div class="sub">${esc(r.period)}</div></div></header>
${r.sections.map((s) => sectionHtml(s, r.sections.length > 1)).join('')}</article>`).join('')}</main></body></html>`;
}

/** A plain spreadsheet file. Text that looks like a formula is made harmless. */
export function reportCsv(report: Report): string {
  const quote = (s: string): string => {
    const safe = /^[=+\-@\t\r]/.test(s) && !/^-?[\d,.]+$/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const out: string[] = [];
  report.sections.forEach((s, i) => {
    if (report.sections.length > 1) out.push(...(i ? [''] : []), quote(s.title));
    out.push(s.columns.map((c) => quote(c.label)).join(','));
    for (const r of s.rows) {
      out.push(s.columns.map((c) => {
        const v = r.cells[c.key];
        if (v === null || v === undefined) return '';
        // Plain numbers, so any program can add them up.
        if (c.type === 'money' || c.type === 'balance') return (Number(v) / 100).toFixed(2);
        return isNumeric(c.type) ? String(v) : quote(cellText(v, c.type).trim());
      }).join(','));
    }
  });
  // The byte-order mark makes Excel read the rupee sign and Tamil text correctly.
  return `﻿${out.join('\r\n')}\r\n`;
}
