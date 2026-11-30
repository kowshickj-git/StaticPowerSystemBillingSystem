import { GROUPS, type GroupCode } from '@shared/accounts';
import type { ISODate } from '@shared/dates';
import { stateName } from '@shared/gst';
import { VOUCHERS } from '@shared/vouchers';
import type { VoucherType } from '@shared/types';
import type { Db, Row } from '../db';
import { getCompany } from '../services/settings';

/**
 * Two XML files for Tally's Import screen: masters first, then transactions.
 * Vouchers are accounting entries only (no stock lines), so they import into any
 * company. Tally writes debits as negative amounts.
 */
const xml = (s: string): string =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
const amount = (paise: number): string => (paise === 0 ? '0.00' : (-paise / 100).toFixed(2));
const tag = (name: string, value: string): string => (value ? `<${name}>${xml(value)}</${name}>` : '');

const envelope = (report: string, company: string, body: string): string => `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
<HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
<BODY><IMPORTDATA>
<REQUESTDESC><REPORTNAME>${report}</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${xml(company)}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC>
<REQUESTDATA>
${body}
</REQUESTDATA>
</IMPORTDATA></BODY>
</ENVELOPE>
`;
const message = (inner: string): string => `<TALLYMESSAGE xmlns:UDF="TallyUDF">\n${inner}\n</TALLYMESSAGE>`;

const DUTY: Record<string, string> = { CGST: 'Central Tax', SGST: 'State Tax', IGST: 'Integrated Tax' };

export function tallyMasters(db: Db): string {
  const rows = db.all(`
    SELECT l.*, p.gstin, p.address, p.city, p.pincode, p.stateCode, p.regType, p.phone, p.email, p.contact, p.id AS partyId
    FROM ledgers l LEFT JOIN parties p ON p.ledgerId = l.id
    WHERE l.opening <> 0 OR p.id IS NOT NULL OR EXISTS (SELECT 1 FROM entries e WHERE e.ledgerId = l.id) ORDER BY l.name`);
  const reg: Record<string, string> = { regular: 'Regular', composition: 'Composition', sez: 'Regular', unregistered: 'Unregistered', overseas: 'Unregistered' };
  const ledgers = rows.filter((l) => l.grp !== 'profit_loss').map((l: Row) => {
    const duty = Object.keys(DUTY).find((d) => l.code && String(l.code).endsWith(d));
    const address = String(l.address ?? '').split('\n').concat([l.city].filter(Boolean)).filter(Boolean);
    return message(`<LEDGER NAME="${xml(l.name)}" ACTION="Create">
<NAME.LIST><NAME>${xml(l.name)}</NAME></NAME.LIST>
<PARENT>${xml(GROUPS[l.grp as GroupCode].name)}</PARENT>
<ISBILLWISEON>${l.partyId ? 'Yes' : 'No'}</ISBILLWISEON>
${l.opening ? `<OPENINGBALANCE>${amount(l.opening)}</OPENINGBALANCE>` : ''}${duty ? `<TAXTYPE>GST</TAXTYPE><GSTDUTYHEAD>${DUTY[duty]}</GSTDUTYHEAD>` : ''}${l.partyId ? `${
      address.length ? `<ADDRESS.LIST TYPE="String">${address.map((a: string) => `<ADDRESS>${xml(a)}</ADDRESS>`).join('')}</ADDRESS.LIST>` : ''}${
      tag('LEDSTATENAME', stateName(l.stateCode))}${tag('PINCODE', l.pincode)}<COUNTRYOFRESIDENCE>India</COUNTRYOFRESIDENCE>${
      tag('GSTREGISTRATIONTYPE', reg[l.regType] ?? '')}${tag('PARTYGSTIN', l.gstin)}${tag('LEDGERPHONE', l.phone)}${tag('LEDGERCONTACT', l.contact)}${tag('EMAIL', l.email)}` : ''}
</LEDGER>`);
  });
  return envelope('All Masters', getCompany(db).name, ledgers.join('\n'));
}

export function tallyVouchers(db: Db, from: ISODate, to: ISODate): { xml: string; count: number } {
  const entries = new Map<number, Row[]>();
  for (const e of db.all(`
    SELECT p.*, l.name AS ledger, (SELECT pa.id FROM parties pa WHERE pa.ledgerId = l.id) AS ledgerParty FROM posted p JOIN ledgers l ON l.id = p.ledgerId
    WHERE p.date BETWEEN ? AND ? ORDER BY p.date, p.voucherId, p.amount < 0, p.id`, from, to)) {
    entries.set(e.voucherId, [...(entries.get(e.voucherId) ?? []), e]);
  }
  const allocations = db.all(`
    SELECT a.voucherId, a.amount, b.number, b.refNo, b.type FROM allocations a LEFT JOIN vouchers b ON b.id = a.againstId JOIN vouchers v ON v.id = a.voucherId
    WHERE v.status = 'active' AND v.date BETWEEN ? AND ?`, from, to);
  const byVoucher = new Map<number, Row[]>();
  for (const a of allocations) byVoucher.set(a.voucherId, [...(byVoucher.get(a.voucherId) ?? []), a]);
  const billName = (type: string, number: string, refNo: string): string => (type !== 'invoice' && refNo ? refNo : number);

  const out: string[] = [];
  for (const [id, rows] of entries) {
    const v = rows[0];
    const type = VOUCHERS[v.type as VoucherType];
    const kind = type.tallyType ?? 'Journal';
    const party = rows.find((e) => e.ledgerParty);
    const day = String(v.date).replace(/-/g, '');
    const lines = rows.map((e) => {
      const debit = e.amount > 0;
      const bills: string[] = [];
      if (e.ledgerParty) {
        const refs = byVoucher.get(id) ?? [];
        const sign = debit ? 1 : -1;
        const bill = (name: string, how: string, paise: number) => bills.push(`<BILLALLOCATIONS.LIST><NAME>${xml(name)}</NAME><BILLTYPE>${how}</BILLTYPE><AMOUNT>${amount(sign * paise)}</AMOUNT></BILLALLOCATIONS.LIST>`);
        if (type.settles) bill(billName(v.type, v.number, v.refNo), 'New Ref', Math.abs(e.amount));
        else {
          let left = Math.abs(e.amount);
          for (const a of refs) {
            if (!a.number || a.amount > left) continue;
            bill(billName(a.type, a.number, a.refNo), 'Agst Ref', a.amount);
            left -= a.amount;
          }
          if (left) bills.push(`<BILLALLOCATIONS.LIST><BILLTYPE>On Account</BILLTYPE><AMOUNT>${amount(sign * left)}</AMOUNT></BILLALLOCATIONS.LIST>`);
        }
      }
      return `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${xml(e.ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${debit ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE><ISPARTYLEDGER>${e.ledgerParty ? 'Yes' : 'No'}</ISPARTYLEDGER><AMOUNT>${amount(e.amount)}</AMOUNT>${bills.join('')}</ALLLEDGERENTRIES.LIST>`;
    });
    const narration = [v.narration, v.mode && `Mode: ${v.mode}`].filter(Boolean).join('. ');
    out.push(message(`<VOUCHER VCHTYPE="${kind}" ACTION="Create" OBJVIEW="Accounting Voucher View">
<DATE>${day}</DATE><EFFECTIVEDATE>${day}</EFFECTIVEDATE>
<VOUCHERTYPENAME>${kind}</VOUCHERTYPENAME><VOUCHERNUMBER>${xml(v.number)}</VOUCHERNUMBER>${tag('REFERENCE', v.refNo || (v.type === 'invoice' ? v.number : ''))}
<PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>${tag('PARTYLEDGERNAME', party?.ledger ?? '')}${tag('NARRATION', narration)}
${lines.join('\n')}
</VOUCHER>`));
  }
  return { xml: envelope('Vouchers', getCompany(db).name, out.join('\n')), count: out.length };
}

export const TALLY_HELP = `IMPORTING INTO TALLY

1. Please try this on a copy of the company first. The files follow Tally's standard
   XML import format but have not been tested with every version of Tally.
2. In TallyPrime press Alt+O (Import) > Masters and choose "1 Tally masters.xml".
3. Then press Alt+O (Import) > Transactions and choose "2 Tally vouchers.xml".
   (Tally.ERP 9: Gateway of Tally > Import of Data.)

Good to know
- The voucher dates must be inside the financial year that is open in Tally.
- To keep our invoice numbers, set the Sales voucher type to manual numbering first.
- Vouchers carry accounting entries and bill references, but not stock items.
  Closing stock is in the Balance Sheet and Stock Summary.
- Expense vouchers come in as Journal vouchers.
- Compare the Trial Balance in Tally with the one in this pack. Opening stock and
  closing stock are the only figures that should differ.
`;
