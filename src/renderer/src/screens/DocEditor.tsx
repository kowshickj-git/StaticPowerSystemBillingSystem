import { ArrowLeft, ChevronDown, Eye, EyeOff, FileDown, FilePlus2, MoreVertical, Paperclip, Plus, Printer, RotateCcw, Save, Settings2, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { GROUPS } from '@shared/accounts';
import { computeDoc, rateBeforeTax } from '@shared/calc';
import { addDays, formatDate, fyOf, type ISODate } from '@shared/dates';
import { isExport, posLabel, stateName, stateTaxLabel, SUPPLY_TYPES, taxModeFor, type SupplyType } from '@shared/gst';
import { inr, money, parseNumber, qtyText } from '@shared/money';
import { documentHtml, type PrintableDoc } from '@shared/print';
import { emptyAddress, type AddressBlock, type DocLine, type Party, type RefValue, type Voucher, type VoucherInput, type VoucherSummary, type VoucherType } from '@shared/types';
import { PRINTABLE_DOCS, VOUCHERS } from '@shared/vouchers';
import { amountInWords } from '@shared/words';
import { api, ApiError, errorText } from '../lib/api';
import { go, goBack, to, useDirty, type Route } from '../lib/router';
import { enterMovesOn, useApp, useHotkeys, useQuery, useRemembered } from '../lib/state';
import { Combo } from '../ui/combo';
import { ask, askText, toast } from '../ui/dialogs';
import {
  Button, Card, Check, cx, DateInput, Empty, Field, IconButton, Input, Loading, Menu, MoneyInput, Notice, NumberInput, Page, Select, TextArea,
} from '../ui/kit';
import { PagePreview, useSettled } from '../ui/preview';
import { AddressFields, GstSelect, ItemForm, LedgerForm, PartyForm, StateSelect, UnitList } from './forms';
import { RefFieldsDialog } from './Settings';

interface EditLine extends DocLine { key: number; open: boolean }

interface Draft {
  id?: number;
  type: VoucherType;
  number: string;
  /** The number came from the series, not from the person. */
  auto: boolean;
  date: ISODate;
  dueDate: ISODate | '';
  dueTouched: boolean;
  partyId: number | null;
  billTo: AddressBlock | null;
  /** 'same', 'other', or the position of a saved address. */
  ship: string;
  shipTo: AddressBlock;
  keepShip: boolean;
  refs: RefValue[];
  pos: string;
  supplyType: SupplyType;
  reverseCharge: boolean;
  itc: boolean;
  affectsStock: boolean;
  refNo: string;
  refDate: ISODate | '';
  againstId: number | null;
  sourceId: number | null;
  lines: EditLine[];
  docDiscount: number;
  roundOff: boolean;
  terms: string;
  notes: string;
  narration: string;
  templateId: number | null;
  bookId: number | null;
  files: string[];
}

let lineKey = 1;
const blankLine = (gstRate = 18): EditLine => ({
  key: lineKey++, open: false, itemId: null, ledgerId: null, name: '', details: '', kind: 'goods', hsn: '', qty: 1, unit: 'nos', rate: 0, discountPct: 0, gstRate,
});
const isBlank = (l: DocLine): boolean => !l.name.trim() && !l.itemId && !l.rate;
const partyAddress = (p: Party): AddressBlock => ({ name: p.name, address: p.address, city: p.city, pincode: p.pincode, stateCode: p.stateCode, gstin: p.gstin, phone: p.phone });
const sameAddress = (a: AddressBlock, b: AddressBlock): boolean => a.name === b.name && a.address === b.address && a.pincode === b.pincode && a.city === b.city;

export function DocEditorScreen({ route }: { route: Route }) {
  const app = useApp();
  const [mode, arg] = route.parts;
  const source = Number(route.query.get('from') || route.query.get('copy')) || null;
  const id = mode === 'edit' ? Number(arg) : null;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const load = async (): Promise<Draft> => {
      const { prefs, company, today } = app.state;
      if (id) return fromVoucher(await api.vouchers.get(id));
      const type = arg as VoucherType;
      const base: Draft = {
        type, number: await api.settings.nextNumber(type, today), auto: true, date: today, dueDate: '', dueTouched: false, partyId: null, billTo: null,
        ship: 'same', shipTo: emptyAddress(), keepShip: false,
        refs: VOUCHERS[type].side === 'sales' ? prefs.refFields.filter((r) => r.enabled).map((r) => ({ id: r.id, label: r.label, value: r.defaultValue })) : [],
        pos: '', supplyType: 'regular', reverseCharge: false, itc: true, affectsStock: true, refNo: '', refDate: '', againstId: null, sourceId: null,
        lines: [blankLine()], docDiscount: 0, roundOff: prefs.roundOff,
        terms: type === 'quotation' ? prefs.quotationTerms : type === 'invoice' || type === 'proforma' ? prefs.invoiceTerms : '',
        notes: '', narration: '', templateId: null, bookId: null, files: [],
      };
      if (source) {
        const from = fromVoucher(await api.vouchers.get(source));
        const note = type === 'credit_note' || type === 'debit_note';
        const copying = route.query.has('copy');
        const refs = from.refs.length ? base.refs.map((r) => ({ ...r, value: from.refs.find((x) => x.id === r.id)?.value ?? r.value })) : base.refs;
        return {
          ...base, partyId: from.partyId, billTo: from.billTo, ship: from.ship, shipTo: from.shipTo, refs, pos: from.pos, supplyType: from.supplyType,
          lines: from.lines, docDiscount: note ? 0 : from.docDiscount, roundOff: from.roundOff, templateId: from.templateId, notes: from.notes,
          terms: copying || type === from.type ? from.terms : base.terms, itc: from.itc, reverseCharge: from.reverseCharge, bookId: from.bookId,
          refNo: type === 'debit_note' ? from.refNo : '', refDate: type === 'debit_note' ? from.refDate : '',
          againstId: note && !copying ? source : null, sourceId: copying || note ? null : source,
        };
      }
      const party = app.party(Number(route.query.get('party')));
      return party ? { ...base, ...choosePartyPatch(base, party, company.stateCode) } : base;
    };
    load().then((d) => { if (live) setDraft(d); }, (e) => { if (live) setError(errorText(e)); });
    return () => { live = false; };
    // The editor loads once for each address.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.key]);

  if (error) return <Page title="Not found"><Empty title={error} action={<Button onClick={() => go('/')}>Go to the dashboard</Button>} /></Page>;
  if (!draft) return <Loading />;
  return <Editor key={route.key} initial={draft} />;
}

function fromVoucher(v: Voucher): Draft {
  return {
    id: v.id, type: v.type, number: v.number, auto: false, date: v.date, dueDate: v.dueDate ?? '', dueTouched: true, partyId: v.partyId, billTo: v.billTo,
    ship: v.shipTo ? 'other' : 'same', shipTo: v.shipTo ?? emptyAddress(), keepShip: false, refs: v.refs, pos: v.pos, supplyType: v.supplyType,
    reverseCharge: v.reverseCharge, itc: v.itc || v.cgst + v.sgst + v.igst === 0, affectsStock: v.affectsStock, refNo: v.refNo, refDate: v.refDate ?? '',
    againstId: v.againstId, sourceId: v.sourceId,
    lines: [...v.lines.map((l) => ({
      key: lineKey++, open: !!l.details, itemId: l.itemId, ledgerId: l.ledgerId, name: l.name, details: l.details, kind: l.kind, hsn: l.hsn, qty: l.qty, unit: l.unit,
      rate: l.rate, discountPct: l.discountPct, gstRate: l.gstRate,
    })), blankLine()],
    docDiscount: v.docDiscount, roundOff: v.roundOffOn, terms: v.terms, notes: v.notes, narration: v.narration, templateId: v.templateId,
    bookId: v.lines[0]?.ledgerId ?? null, files: [],
  };
}

function choosePartyPatch(d: Draft, p: Party, home: string): Partial<Draft> {
  const buying = VOUCHERS[d.type].side === 'purchase';
  const noGst = buying && (p.regType === 'unregistered' || p.regType === 'composition');
  return {
    partyId: p.id, billTo: partyAddress(p), ship: 'same', shipTo: { ...emptyAddress(), stateCode: p.stateCode }, pos: p.stateCode || home,
    supplyType: buying ? 'regular' : p.regType === 'sez' ? 'sez_wp' : p.regType === 'overseas' ? 'exp_wop' : 'regular',
    itc: !buying || !!p.gstin, dueDate: '', dueTouched: false, againstId: null,
    // Suppliers outside regular GST do not charge it.
    lines: noGst ? d.lines.map((l) => ({ ...l, gstRate: 0 })) : d.lines,
  };
}

/* ------------------------------ Editor ------------------------------ */

function Editor({ initial }: { initial: Draft }) {
  const app = useApp();
  const { state, masters } = app;
  const [d, setD] = useState(initial);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState<{ message: string; field?: string } | null>(null);
  const [dialog, setDialog] = useState<null | { kind: 'party'; name: string; edit?: boolean } | { kind: 'item'; name: string; line: number } | { kind: 'ledger'; name: string } | { kind: 'refs' }>(null);
  const [editBill, setEditBill] = useState(false);
  const [more, setMore] = useState(initial.supplyType !== 'regular' || initial.reverseCharge);
  const [preview, setPreview] = useRemembered('preview', window.innerWidth >= 1500);
  const grid = useRef<HTMLDivElement>(null);
  useDirty(changed);

  const meta = VOUCHERS[d.type];
  const what = meta.label.toLowerCase();
  const sales = meta.side === 'sales';
  const note = d.type === 'credit_note' || d.type === 'debit_note';
  const isPurchase = d.type === 'purchase';
  const books = isPurchase || d.type === 'debit_note';
  const printable = PRINTABLE_DOCS.includes(d.type);
  const party = app.party(d.partyId);
  const home = state.company.stateCode;

  const set = (patch: Partial<Draft>) => { setD((x) => ({ ...x, ...patch })); setChanged(true); setProblem(null); };
  const err = (field: string) => (problem?.field === field ? problem.message : null);
  const setLine = (key: number, patch: Partial<EditLine>) => {
    setD((x) => {
      const lines = x.lines.map((l) => (l.key === key ? { ...l, ...patch } : l));
      // There is always an empty row ready at the bottom.
      if (!isBlank(lines[lines.length - 1])) lines.push(blankLine(lines[lines.length - 1].gstRate));
      return { ...x, lines };
    });
    setChanged(true);
    setProblem(null);
  };

  const mode = sales
    ? taxModeFor(home, isExport(d.supplyType) ? '96' : d.pos || d.billTo?.stateCode || home, d.supplyType, !!state.company.gstin)
    : taxModeFor(d.billTo?.stateCode || home, home, 'regular');
  const filled = useMemo(() => d.lines.filter((l) => !isBlank(l)), [d.lines]);
  const totals = useMemo(
    () => computeDoc(filled, { mode, docDiscount: d.docDiscount, roundOff: d.roundOff, reverseCharge: d.reverseCharge }),
    [filled, mode, d.docDiscount, d.roundOff, d.reverseCharge],
  );
  const lineTotals = new Map(filled.map((l, i) => [l.key, totals.lines[i]]));

  // Due date follows the date and the customer's credit period until it is changed by hand.
  const days = d.type === 'quotation' || d.type === 'proforma' ? state.prefs.quoteDays : party?.creditDays ?? state.prefs.creditDays;
  const hasDue = meta.settles || d.type === 'quotation' || d.type === 'proforma';
  const dueDate = hasDue ? (d.dueTouched && d.dueDate ? d.dueDate : d.date ? addDays(d.date, days) : '') : '';

  // A date in another financial year takes a number from that year's series.
  const fy = d.date ? fyOf(d.date) : '';
  const startFy = useRef(fyOf(initial.date));
  useEffect(() => {
    if (!d.auto || !fy || (fy === startFy.current && d.number)) return;
    startFy.current = fy;
    let live = true;
    void api.settings.nextNumber(d.type, d.date).then((number) => { if (live) setD((x) => (x.auto ? { ...x, number } : x)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fy, d.auto]);

  const bills = useQuery<VoucherSummary[]>(
    async () => (note && d.partyId ? api.vouchers.list({ types: [d.type === 'credit_note' ? 'invoice' : 'purchase'], partyId: d.partyId, status: 'active' }) : []),
    [note, d.partyId],
  );
  const against = bills.data?.find((b) => b.id === d.againstId);

  const shipAddress: AddressBlock | null = d.ship === 'same' ? null : d.ship === 'other' ? d.shipTo : party?.shipping[Number(d.ship)] ?? null;

  /* ------------------------------ Saving ------------------------------ */

  const toInput = (): VoucherInput => ({
    id: d.id, type: d.type, number: d.auto ? '' : d.number, date: d.date, dueDate: dueDate || null, partyId: d.partyId, billTo: d.billTo, shipTo: shipAddress,
    refs: d.refs, pos: d.pos, supplyType: d.supplyType, reverseCharge: d.reverseCharge, itc: d.itc, affectsStock: d.affectsStock,
    refNo: d.refNo, refDate: d.refDate || null, againstId: d.againstId, sourceId: d.sourceId,
    lines: d.lines.map(({ key: _k, open: _o, ...l }) => ({ ...l, ledgerId: books ? d.bookId : null })),
    docDiscount: d.docDiscount, roundOff: d.roundOff, terms: d.terms, notes: d.notes, narration: d.narration, templateId: d.templateId,
  });

  const save = async (then: 'view' | 'new' | 'pdf' | 'print') => {
    if (busy) return;
    (document.activeElement as HTMLElement | null)?.blur();
    // Let the box being typed in hand over its value first.
    await new Promise((r) => setTimeout(r, 0));
    latest.current(then);
  };
  const latest = useRef<(then: 'view' | 'new' | 'pdf' | 'print') => void>(() => undefined);
  latest.current = async (then) => {
    setBusy(then);
    setProblem(null);
    try {
      const saved = await api.vouchers.save(toInput());
      setChanged(false);
      if (d.files.length) {
        await api.files.add(saved.id, d.files).catch((e) => toast.error(`The ${what} was saved, but the files were not attached: ${errorText(e)}`));
      }
      if (d.keepShip && party && d.ship === 'other' && !party.shipping.some((s) => sameAddress(s, d.shipTo))) {
        await api.masters.saveParty({ ...party, shipping: [...party.shipping, d.shipTo] }).catch(() => undefined);
      }
      await app.refresh();
      if (then === 'new') {
        toast.ok(`${meta.label} ${saved.number} saved`, [{ label: 'Open it', run: () => void go(`/view/${saved.id}`) }]);
        await go(to(`/new/${d.type}`, { t: Date.now() }), { force: true, replace: true });
        return;
      }
      await go(to(`/view/${saved.id}`, then === 'view' ? {} : { do: then }), { force: true, replace: true });
      toast.ok(`${meta.label} ${saved.number} saved`, [{ label: `New ${what}`, run: () => void go(`/new/${d.type}`) }]);
    } catch (e) {
      const p = { message: errorText(e), field: e instanceof ApiError ? e.field : undefined };
      // Drawn at once, so the box with the mistake can be found and chosen.
      flushSync(() => { setProblem(p); setBusy(''); });
      const row = /^lines\.(\d+)$/.exec(p.field ?? '');
      const el = row ? grid.current?.querySelectorAll<HTMLElement>('.line')[Number(row[1])]?.querySelector('input') : document.querySelector<HTMLElement>('.page .field.invalid input, .page .field.invalid select');
      el?.scrollIntoView({ block: 'center' });
      el?.focus();
    } finally {
      setBusy('');
    }
  };

  useHotkeys({
    'ctrl+s': () => void save('view'),
    'ctrl+shift+s': () => void save('new'),
    'alt+p': () => setPreview(!preview),
    'alt+c': () => setDialog({ kind: 'party', name: '' }),
  });

  /* ------------------------------ Lines ------------------------------ */

  const pickItem = (line: EditLine, itemId: number) => {
    const item = app.item(itemId);
    if (!item) return;
    const rate = sales ? item.saleRate : item.purchaseRate || 0;
    setLine(line.key, {
      itemId, name: item.name, details: item.details, open: !!item.details || line.open, kind: item.kind, hsn: item.hsn, unit: item.unit, rate,
      gstRate: !sales && party && !party.gstin ? 0 : item.gstRate, qty: line.qty || 1,
    });
    setTimeout(() => {
      const row = grid.current?.querySelector<HTMLInputElement>(`[data-line="${line.key}"] .q-qty`);
      row?.focus();
    }, 0);
  };
  const moveLine = (index: number, by: number) => {
    const lines = [...d.lines];
    const [x] = lines.splice(index, 1);
    lines.splice(index + by, 0, x);
    set({ lines });
  };
  const removeLine = (key: number) => {
    const lines = d.lines.filter((l) => l.key !== key);
    set({ lines: lines.length && isBlank(lines[lines.length - 1]) ? lines : [...lines, blankLine()] });
  };
  const inclusivePrice = async (l: EditLine) => {
    const typed = await askText({ title: 'Price including GST', body: `The price before GST is worked out at ${l.gstRate}%.`, confirm: 'Use this price', input: { label: 'Price with GST', placeholder: 'For example 46020', required: true } });
    if (typed === null) return;
    const n = parseNumber(typed);
    if (Number.isNaN(n) || n < 0) toast.error('Enter the price as a number.');
    else setLine(l.key, { rate: rateBeforeTax(n, l.gstRate) });
  };
  const fillFromBill = async (bill: VoucherSummary) => {
    const full = fromVoucher(await api.vouchers.get(bill.id));
    const replace = !filled.length || (await ask({ title: `Copy the items from ${bill.number}?`, body: 'This replaces the items here. You can then remove what was not returned.', confirm: 'Copy items', cancel: 'Keep my items' }));
    set({
      againstId: bill.id, billTo: full.billTo, pos: full.pos, supplyType: full.supplyType, itc: full.itc, reverseCharge: full.reverseCharge, bookId: full.bookId,
      ...(d.type === 'debit_note' ? { refNo: full.refNo, refDate: full.refDate } : {}), ...(replace ? { lines: full.lines, docDiscount: 0 } : {}),
    });
  };

  /* ------------------------------ Live preview ------------------------------ */

  const printDoc: PrintableDoc = {
    type: d.type, number: d.number, date: d.date || state.today, dueDate: dueDate || null, billTo: d.billTo, shipTo: shipAddress, refs: d.refs, pos: d.pos,
    supplyType: d.supplyType, taxMode: mode, reverseCharge: d.reverseCharge, lines: filled, docDiscount: d.docDiscount, roundOffOn: d.roundOff,
    terms: d.terms, notes: d.notes, cancelled: false, refNo: d.refNo, refDate: d.refDate || null, against: against ? { number: against.number, date: against.date } : null,
  };
  const template = state.templates.find((t) => t.id === d.templateId) ?? state.templates.find((t) => t.isDefault) ?? state.templates[0];
  const showPreview = printable && preview;
  const html = useMemo(
    () => (showPreview ? documentHtml({ company: state.company, prefs: state.prefs, template, bank: state.bank, doc: printDoc }) : ''),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [showPreview, JSON.stringify(printDoc), state.company, state.prefs, template, state.bank],
  );
  const settledHtml = useSettled(html);

  /* ------------------------------ Choices ------------------------------ */

  const parties = useMemo(() => masters.parties
    .filter((p) => (p.active || p.id === d.partyId) && (sales ? p.kind !== 'supplier' : p.kind !== 'customer'))
    .concat(masters.parties.filter((p) => p.active && (sales ? p.kind === 'supplier' : p.kind === 'customer')))
    .map((p) => ({
      id: p.id, label: p.name, sub: [p.gstin, p.city || stateName(p.stateCode)].filter(Boolean).join('  '), words: `${p.phone} ${p.contact}`,
      group: (sales ? p.kind === 'supplier' : p.kind === 'customer') ? (sales ? 'Suppliers' : 'Customers') : undefined,
      right: p.balance ? (p.balance > 0 ? `owes ${inr(p.balance)}` : `${inr(-p.balance)} advance or due`) : undefined,
    })), [masters.parties, sales, d.partyId]);
  const items = useMemo(() => masters.items.filter((i) => i.active).map((i) => ({
    id: i.id, label: i.name, sub: [i.hsn, i.category].filter(Boolean).join('  '), words: i.sku,
    right: [sales ? (i.saleRate ? `₹${qtyText(i.saleRate)}` : '') : i.purchaseRate ? `₹${qtyText(i.purchaseRate)}` : '', i.trackStock ? `${qtyText(i.qty)} in stock` : ''].filter(Boolean).join('  '),
  })), [masters.items, sales]);
  const bookable = masters.ledgers.filter((l) => l.active && ['purchases', 'fixed_assets', 'direct_expenses', 'indirect_expenses'].includes(l.grp) && l.code !== 'PURCHASE_RETURN' && l.code !== 'ROUND' && l.code !== 'DISC_ALLOWED');
  const bookId = d.bookId ?? masters.ledgers.find((l) => l.code === 'PURCHASE')?.id ?? null;

  const overLimit = sales && d.type === 'invoice' && party && party.creditLimit > 0 && party.balance + totals.total > party.creditLimit;
  const missingHsn = sales && !!state.company.gstin && (d.type === 'invoice' || d.type === 'credit_note') && filled.some((l) => !l.hsn);
  const locked = state.prefs.lockDate && d.date && d.date <= state.prefs.lockDate;
  const partyWord = sales ? 'customer' : 'supplier';
  const title = d.id ? `Edit ${what} ${initial.number}` : `New ${what}`;

  return (
    <div className={cx('editor', showPreview && 'with-preview')}>
      <Page
        title={title} subtitle={d.sourceId && !d.id ? 'Copied from the earlier document. Check it and save.' : undefined}
        back={<IconButton icon={ArrowLeft} label="Back" onClick={() => void goBack(`/list/${d.type}`)} />}
        actions={printable && <Button icon={preview ? EyeOff : Eye} onClick={() => setPreview(!preview)} hint="Alt P">{preview ? 'Hide preview' : 'Show preview'}</Button>}
      >
        <UnitList />
        <div onKeyDown={enterMovesOn}>
          {locked && <Notice tone="warn">The books are locked up to {formatDate(state.prefs.lockDate)}. Choose a later date, or move the lock date in Settings.</Notice>}

          <Card className="doc-top">
            <div className="doc-party">
              <Field label={sales ? 'Bill to' : 'Supplier'} required error={err('partyId')} action={<button type="button" className="link" onClick={() => setDialog({ kind: 'party', name: '' })}>New {partyWord} <kbd>Alt C</kbd></button>}>
                <Combo
                  value={d.partyId} options={parties} placeholder={`Type the ${partyWord}'s name, phone or GSTIN`} autoFocus={!d.id && !d.partyId}
                  onPick={(o) => { const p = app.party(o.id); if (p) set(choosePartyPatch(d, p, home)); setEditBill(false); }}
                  onCreate={(name) => setDialog({ kind: 'party', name })} createLabel={`Add ${partyWord}`}
                />
              </Field>
              {party && d.billTo && !editBill && (
                <div className="address">
                  <div>
                    {d.billTo.name !== party.name && <b>{d.billTo.name}</b>}
                    <div className="address-text">{[d.billTo.address, [d.billTo.city, d.billTo.pincode].filter(Boolean).join(' - ')].filter(Boolean).join('\n') || 'No address saved'}</div>
                    <div className="quiet">{[d.billTo.gstin ? `GSTIN ${d.billTo.gstin}` : 'No GSTIN', stateName(d.billTo.stateCode)].filter(Boolean).join('  ·  ')}</div>
                    {party.balance !== 0 && (
                      <div className={party.balance > 0 === sales ? 'warn-text' : 'good-text'}>
                        {party.balance > 0 ? `Owes you ${inr(party.balance)}` : `You owe, or hold an advance of, ${inr(-party.balance)}`}
                      </div>
                    )}
                  </div>
                  <div className="address-actions">
                    <button type="button" className="link" onClick={() => setEditBill(true)}>Change for this {what}</button>
                    <button type="button" className="link" onClick={() => setDialog({ kind: 'party', name: party.name, edit: true })}>Edit {partyWord}</button>
                  </div>
                </div>
              )}
              {editBill && d.billTo && (
                <div className="sub-card">
                  <div className="sub-head"><b>Details for this {what} only</b><button type="button" className="link" onClick={() => setEditBill(false)}>Done</button></div>
                  <AddressFields value={d.billTo} onChange={(patch) => set({ billTo: { ...d.billTo!, ...patch }, ...(patch.stateCode && sales ? { pos: patch.stateCode } : {}) })} />
                </div>
              )}
              {sales && party && (
                <>
                  <Field label="Ship to">
                    <Select value={d.ship} onChange={(ship) => set({ ship })} options={[
                      { value: 'same', label: 'Same as Bill to' },
                      ...party.shipping.map((s, i) => ({ value: String(i), label: [s.name, s.address.split('\n')[0]].filter(Boolean).join(', ') })),
                      { value: 'other', label: 'Another address' },
                    ]} />
                  </Field>
                  {d.ship === 'other' && (
                    <div className="sub-card">
                      <AddressFields withGstin={false} value={d.shipTo} onChange={(patch) => set({ shipTo: { ...d.shipTo, ...patch } })} />
                      {!party.shipping.some((s) => sameAddress(s, d.shipTo)) && <Check checked={d.keepShip} onChange={(keepShip) => set({ keepShip })}>Save this address for {party.name}</Check>}
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="doc-facts">
              <div className="grid2">
                <Field label={`${meta.label} no.`} error={err('number')} hint={d.auto ? 'Automatic' : d.id ? undefined : 'Typed by you'}
                  action={!d.id && !d.auto ? <button type="button" className="link" title="Use the next number" onClick={() => { startFy.current = ''; set({ auto: true, number: '' }); }}><RotateCcw size={12} /> Automatic</button> : undefined}>
                  <Input className="mono strong" value={d.number} maxLength={40} onChange={(e) => set({ number: e.target.value, auto: false })} />
                </Field>
                <Field label="Date" required error={err('date')} hint={!d.id && d.date === state.today ? 'Today' : undefined}><DateInput value={d.date} onChange={(date) => set({ date })} /></Field>
                {isPurchase && (
                  <>
                    <Field label="Supplier's bill no." required error={err('refNo')}><Input value={d.refNo} onChange={(e) => set({ refNo: e.target.value })} /></Field>
                    <Field label="Supplier's bill date" error={err('refDate')}><DateInput value={d.refDate} onChange={(refDate) => set({ refDate })} /></Field>
                  </>
                )}
                {hasDue && (
                  <Field label={meta.settles ? 'Due date' : 'Valid until'} error={err('dueDate')} hint={!d.dueTouched ? `${days} days` : undefined}>
                    <DateInput value={dueDate} onChange={(x) => set({ dueDate: x, dueTouched: !!x })} />
                  </Field>
                )}
                {printable && (
                  <Field label="Template"><Select value={String(template.id)} onChange={(t) => set({ templateId: Number(t) })} options={state.templates.map((t) => ({ value: String(t.id), label: t.name }))} /></Field>
                )}
                {note && (
                  <Field label={d.type === 'credit_note' ? 'Against invoice' : 'Against purchase bill'} span={2} error={err('againstId')} hint={d.partyId ? undefined : `Choose the ${partyWord} first`}>
                    <Combo value={d.againstId} disabled={!d.partyId} placeholder="Choose the original bill" emptyText="No bills found"
                      options={(bills.data ?? []).map((b) => ({ id: b.id, label: d.type === 'debit_note' && b.refNo ? `${b.refNo} (${b.number})` : b.number, sub: formatDate(b.date), right: inr(b.total) }))}
                      onPick={(o) => { const b = bills.data?.find((x) => x.id === o.id); if (b) void fillFromBill(b); }} onClear={() => set({ againstId: null })} />
                  </Field>
                )}
                {books && (
                  <Field label="Book under" span={2} hint={GROUPS[masters.ledgers.find((l) => l.id === bookId)?.grp ?? 'purchases'].name === GROUPS.purchases.name ? 'Goods for resale. Stock goes up.' : 'This does not change stock'}>
                    <Combo value={bookId} onPick={(o) => set({ bookId: o.id })} onCreate={(name) => setDialog({ kind: 'ledger', name })} createLabel="Add account"
                      options={bookable.map((l) => ({ id: l.id, label: l.name, group: GROUPS[l.grp].name })).sort((a, b) => Number(b.group === GROUPS.purchases.name) - Number(a.group === GROUPS.purchases.name) || a.group.localeCompare(b.group))} />
                  </Field>
                )}
              </div>
              {sales && (
                <>
                  <div className="refs-head"><span>References</span><button type="button" className="link" onClick={() => setDialog({ kind: 'refs' })}><Settings2 size={12} /> Edit these boxes</button></div>
                  <div className="grid2 tight">
                    {d.refs.map((r, i) => (
                      <Field key={r.id} label={r.label}><Input value={r.value} maxLength={200} onChange={(e) => set({ refs: d.refs.map((x, k) => (k === i ? { ...x, value: e.target.value } : x)) })} /></Field>
                    ))}
                    {!d.refs.length && <p className="quiet span2">No reference boxes are switched on.</p>}
                  </div>
                </>
              )}
              <button type="button" className="link more-toggle" aria-expanded={more} onClick={() => setMore(!more)}><ChevronDown size={14} className={cx(more && 'flip')} /> GST and other options</button>
              {more && (
                <div className="grid2 tight">
                  {sales && (
                    <>
                      <Field label="Place of supply" hint="Follows the Bill to state"><StateSelect value={isExport(d.supplyType) ? '96' : d.pos} disabled={isExport(d.supplyType)} onChange={(pos) => set({ pos })} /></Field>
                      <Field label="Type of supply"><Select value={d.supplyType} onChange={(supplyType) => set({ supplyType })} options={(Object.keys(SUPPLY_TYPES) as SupplyType[]).map((t) => ({ value: t, label: SUPPLY_TYPES[t].label }))} /></Field>
                    </>
                  )}
                  {books && <div className="span2"><Check checked={d.reverseCharge} onChange={(reverseCharge) => set({ reverseCharge })} hint="You pay this GST to the government yourself, not to the supplier">Reverse charge</Check></div>}
                  {note && <div className="span2"><Check checked={d.affectsStock} onChange={(affectsStock) => set({ affectsStock })} hint="Switch off if this only changes the price">{d.type === 'credit_note' ? 'The goods came back into stock' : 'The goods were sent back'}</Check></div>}
                  <Field label="Private note" span={2} hint="Kept in your books and not printed"><Input value={d.narration} onChange={(e) => set({ narration: e.target.value })} /></Field>
                </div>
              )}
            </div>
          </Card>

          <Card flush className="lines-card">
            <div className={cx('lines', err('lines') && 'invalid')} ref={grid} role="table" aria-label="Items">
              <div className="line-head" role="row">
                <span>#</span><span>Item</span><span>HSN/SAC</span><span className="r">Qty</span><span>Unit</span><span className="r">Rate</span><span className="r">Disc %</span><span>GST</span><span className="r">Amount</span><span />
              </div>
              {d.lines.map((l, i) => {
                const item = app.item(l.itemId);
                const x = lineTotals.get(l.key);
                const before = d.id ? initial.lines.filter((o) => o.itemId === l.itemId).reduce((n, o) => n + (isBlank(o) ? 0 : o.qty), 0) : 0;
                const short = d.type === 'invoice' && item?.trackStock && l.qty > item.qty + before;
                const bad = err(`lines.${i}`);
                const last = i === d.lines.length - 1 && isBlank(l);
                return (
                  <div key={l.key} data-line={l.key} className={cx('line', bad && 'bad', last && 'spare')} role="row">
                    <span className="line-no">{last ? <Plus size={14} /> : i + 1}</span>
                    <div className="line-item">
                      <Combo
                        freeText value={l.itemId} text={l.name} options={items} aria-label={`Item ${i + 1}`} placeholder={last ? 'Add an item' : 'Item name'} emptyText="Not in your list. It is kept as typed."
                        onText={(name) => { const hit = masters.items.find((m) => m.active && m.name.toLowerCase() === name.trim().toLowerCase()); setLine(l.key, { name, itemId: hit?.id ?? null }); }}
                        onPick={(o) => pickItem(l, o.id)} onCreate={(name) => setDialog({ kind: 'item', name, line: l.key })} createLabel="Save as a new item"
                      />
                      {bad && <div className="field-error">{bad.replace(/^Line \d+: /, '')}</div>}
                      {short && <div className="warn-text small-text">Only {qtyText(Math.max(0, item!.qty + before))} in stock</div>}
                      {l.open
                        ? <TextArea rows={2} className="line-details" aria-label={`Details for item ${i + 1}`} placeholder="Serial numbers, warranty or other details (printed)" value={l.details} onChange={(e) => setLine(l.key, { details: e.target.value })} />
                        : !last && <button type="button" tabIndex={-1} className="link small-text" onClick={() => setLine(l.key, { open: true })}>Add serial numbers or details</button>}
                    </div>
                    <Input aria-label="HSN or SAC" className="mono" value={l.hsn} maxLength={8} inputMode="numeric" onChange={(e) => setLine(l.key, { hsn: e.target.value.replace(/\D/g, '') })} />
                    <NumberInput aria-label="Quantity" className="q-qty" decimals={3} value={l.qty} onChange={(qty) => setLine(l.key, { qty })} />
                    <Input aria-label="Unit" list="units" value={l.unit} maxLength={20} onChange={(e) => setLine(l.key, { unit: e.target.value })} />
                    <NumberInput aria-label="Rate before GST" blankZero fixed negative={sales} decimals={4} value={l.rate} onChange={(rate) => setLine(l.key, { rate })} />
                    <NumberInput aria-label="Discount percent" blankZero decimals={3} value={l.discountPct} onChange={(discountPct) => setLine(l.key, { discountPct })} />
                    <GstSelect aria-label="GST rate" value={l.gstRate} onChange={(gstRate) => setLine(l.key, { gstRate })} />
                    <span className="line-amount">{x ? money(x.amount) : ''}</span>
                    <span>
                      {!last && (
                        <Menu label="Row options" items={[
                          { label: 'Enter price including GST', run: () => void inclusivePrice(l) },
                          i > 0 && { label: 'Move up', run: () => moveLine(i, -1) },
                          i < d.lines.length - 2 && { label: 'Move down', run: () => moveLine(i, 1) },
                          { label: 'Make a copy', run: () => { const lines = [...d.lines]; lines.splice(i + 1, 0, { ...l, key: lineKey++ }); set({ lines }); } },
                          { label: 'Delete row', icon: Trash2, danger: true, line: true, run: () => removeLine(l.key) },
                        ]}>{(p) => <IconButton {...p} icon={MoreVertical} label="Row options" tabIndex={-1} />}</Menu>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
            {err('lines') && <div className="field-error pad">{err('lines')}</div>}
          </Card>

          <div className="doc-bottom">
            <div>
              <Card>
                <div className="words-box"><span>Amount in words</span><b aria-live="polite">{amountInWords(totals.total)}</b></div>
                <Field label="Remarks" hint="Printed"><TextArea rows={2} value={d.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
                {sales && <Field label="Terms and conditions" hint="Printed. You can change the usual terms in Settings."><TextArea rows={3} value={d.terms} onChange={(e) => set({ terms: e.target.value })} /></Field>}
              </Card>
              <Attachments id={d.id} files={d.files} important={isPurchase} onChange={(files) => set({ files })} />
            </div>
            <Card className="totals">
              <div className="total-row"><span>Subtotal</span><b>{money(totals.subtotal)}</b></div>
              <div className={cx('total-row', err('docDiscount') && 'invalid')}><label htmlFor="doc-discount">Discount (₹)</label><MoneyInput id="doc-discount" value={d.docDiscount} onChange={(docDiscount) => set({ docDiscount })} /></div>
              {err('docDiscount') && <div className="field-error">{err('docDiscount')}</div>}
              {(totals.docDiscount > 0 || totals.tax > 0) && <div className="total-row"><span>Taxable value</span><b>{money(totals.taxable)}</b></div>}
              {totals.byRate.filter((r) => r.rate > 0).map((r) => (mode === 'intra' ? (
                <div key={r.rate}>
                  <div className="total-row"><span>CGST {r.rate / 2}%</span><b>{money(r.cgst)}</b></div>
                  <div className="total-row"><span>{sales ? stateTaxLabel(home) : 'SGST'} {r.rate / 2}%</span><b>{money(r.sgst)}</b></div>
                </div>
              ) : mode === 'inter' ? <div key={r.rate} className="total-row"><span>IGST {r.rate}%</span><b>{money(r.igst)}</b></div> : null))}
              {d.reverseCharge && totals.tax > 0 && <p className="quiet small-text">Reverse charge: this GST is not added to the bill.</p>}
              <div className="total-row"><Check checked={d.roundOff} onChange={(roundOff) => set({ roundOff })}>Round off</Check><b>{money(totals.roundOff)}</b></div>
              <div className="total-row grand"><span>Total</span><b>{inr(totals.total)}</b></div>
              <p className="quiet small-text">
                {mode === 'intra' ? `CGST + SGST: ${sales ? `supply within ${stateName(home)}` : 'the supplier is in your state'}.`
                  : mode === 'inter' ? `IGST: ${sales ? (isExport(d.supplyType) || d.supplyType.startsWith('sez') ? SUPPLY_TYPES[d.supplyType].label : `place of supply is ${posLabel(d.pos || d.billTo?.stateCode || '')}`) : `the supplier is in ${stateName(d.billTo?.stateCode ?? '')}`}.`
                  : state.company.gstin ? 'No GST on this supply.' : 'No GST, because your company has no GSTIN.'}
              </p>
              {books && totals.tax > 0 && (
                <div className={cx(err('itc') && 'invalid')}>
                  <Check checked={d.itc} onChange={(itc) => set({ itc })} hint={d.itc ? `${inr(totals.tax)} reduces the GST you pay` : 'The GST is added to the cost instead'}>Claim GST credit</Check>
                  {err('itc') && <div className="field-error">{err('itc')}</div>}
                </div>
              )}
            </Card>
          </div>

          {overLimit && <Notice tone="warn">{party!.name} will owe {inr(party!.balance + totals.total)}, which is above their credit limit of {inr(party!.creditLimit)}. You can still save.</Notice>}
          {missingHsn && <Notice>Some items have no HSN/SAC code. GST invoices need one, for example 8504 for a UPS.</Notice>}
          {problem && <Notice tone="bad">{problem.message}</Notice>}
        </div>

        <footer className="save-bar">
          <div className="save-total"><span>Total</span><b>{inr(totals.total)}</b></div>
          <div className="save-actions">
            <Button onClick={() => void goBack(`/list/${d.type}`)}>Cancel</Button>
            <Menu label="More ways to save" items={[
              printable && { label: 'Save and make a PDF', icon: FileDown, run: () => void save('pdf') },
              printable && { label: 'Save and print', icon: Printer, run: () => void save('print') },
              { label: `Save and start another`, icon: FilePlus2, hint: 'Ctrl Shift S', run: () => void save('new') },
            ]}>{(p) => <Button {...p} icon={ChevronDown} busy={!!busy && busy !== 'view'}>Save and...</Button>}</Menu>
            <Button kind="primary" icon={Save} busy={busy === 'view'} disabled={!!busy} onClick={() => void save('view')} hint="Ctrl S">Save {what}</Button>
          </div>
        </footer>
      </Page>

      {showPreview && (
        <aside className="preview-pane" aria-label="Live preview">
          <div className="preview-head"><span>Live preview</span><IconButton icon={X} label="Hide preview" onClick={() => setPreview(false)} /></div>
          <div className="preview-scroll"><PagePreview html={settledHtml} /></div>
        </aside>
      )}

      {dialog?.kind === 'party' && (
        <PartyForm kind={sales ? 'customer' : 'supplier'} party={dialog.edit ? party : undefined} name={dialog.edit ? '' : dialog.name} onClose={() => setDialog(null)}
          onSaved={(p) => { setDialog(null); set(choosePartyPatch(d, p, home)); }} />
      )}
      {dialog?.kind === 'item' && (
        <ItemForm name={dialog.name} onClose={() => setDialog(null)} onSaved={(i) => {
          const line = d.lines.find((l) => l.key === dialog.line);
          setDialog(null);
          const typed = line?.rate || 0;
          setLine(dialog.line, { itemId: i.id, name: i.name, kind: i.kind, hsn: i.hsn, unit: i.unit, rate: typed || (sales ? i.saleRate : i.purchaseRate), gstRate: i.gstRate, details: i.details, open: !!i.details });
        }} />
      )}
      {dialog?.kind === 'ledger' && (
        <LedgerForm name={dialog.name} grp="fixed_assets" groups={['purchases', 'direct_expenses', 'indirect_expenses', 'fixed_assets']} onClose={() => setDialog(null)} onSaved={(l) => { setDialog(null); set({ bookId: l.id }); }} />
      )}
      {dialog?.kind === 'refs' && (
        <RefFieldsDialog onClose={() => setDialog(null)} onSaved={(fields) => {
          setDialog(null);
          // Keep what is already typed, and follow the new list of boxes.
          set({ refs: fields.filter((x) => x.enabled).map((x) => ({ id: x.id, label: x.label, value: d.refs.find((r) => r.id === x.id)?.value ?? x.defaultValue })) });
        }} />
      )}
    </div>
  );
}

/* ------------------------------ Attachments ------------------------------ */

const fileName = (p: string): string => p.split(/[\\/]/).pop() ?? p;

/** Files chosen before the first save are attached as soon as the entry exists. */
export function Attachments({ id, files, onChange, important = false }: { id?: number; files: string[]; onChange: (files: string[]) => void; important?: boolean }) {
  const { refresh } = useApp();
  const saved = useQuery(async () => (id ? (await api.vouchers.get(id)).files : []), [id]);
  const [over, setOver] = useState(false);

  const add = async (paths: string[]) => {
    if (!paths.length) return;
    if (!id) { onChange([...new Set([...files, ...paths])]); return; }
    try {
      await api.files.add(id, paths);
      await refresh();
    } catch (e) { toast.error(errorText(e)); }
  };
  const remove = async (fileId: number, name: string) => {
    if (!(await ask({ title: `Remove "${name}"?`, body: 'The attached copy will be deleted. Your original file is not touched.', confirm: 'Remove', danger: true }))) return;
    try {
      await api.files.remove(fileId);
      await refresh();
    } catch (e) { toast.error(errorText(e)); }
  };

  return (
    <Card
      title={important ? 'Bill copy' : 'Attached files'} subtitle={important ? 'Attach the supplier\'s bill. It goes into the auditor pack.' : 'Purchase order, delivery proof or photos. Not printed.'}
      actions={<Button small icon={Paperclip} onClick={async () => { try { await add(await api.files.pick()); } catch (e) { toast.error(errorText(e)); } }}>Attach</Button>}
      className={cx('attach', over && 'over')}
    >
      <div
        className="drop" onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void add(Array.from(e.dataTransfer.files).map((f) => window.sps.pathForFile(f)).filter(Boolean)); }}
      >
        {saved.data?.map((f) => (
          <div key={f.id} className="file-row">
            <button type="button" className="link" onClick={() => api.files.open(f.id).catch((e) => toast.error(errorText(e)))}>{f.name}</button>
            <span className="quiet">{Math.max(1, Math.round(f.size / 1024)).toLocaleString('en-IN')} KB</span>
            <IconButton icon={X} size={14} label={`Remove ${f.name}`} onClick={() => void remove(f.id, f.name)} />
          </div>
        ))}
        {files.map((p) => (
          <div key={p} className="file-row"><span>{fileName(p)}</span><span className="quiet">Attached when you save</span><IconButton icon={X} size={14} label={`Remove ${fileName(p)}`} onClick={() => onChange(files.filter((x) => x !== p))} /></div>
        ))}
        {!saved.data?.length && !files.length && <p className="quiet">Drop files here, or press Attach.</p>}
      </div>
    </Card>
  );
}
