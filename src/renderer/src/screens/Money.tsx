import { ArrowRight, Plus, Trash2, Wand2 } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { GROUPS } from '@shared/accounts';
import { computeDoc } from '@shared/calc';
import { addDays, formatDate, type ISODate } from '@shared/dates';
import { taxModeFor } from '@shared/gst';
import { inr, money, qtyText, type Paise } from '@shared/money';
import { emptyAddress, type DocLine, type Ledger, type OpenBill, type Voucher, type VoucherInput, type VoucherType } from '@shared/types';
import { PAYMENT_MODES, VOUCHERS } from '@shared/vouchers';
import { amountInWords } from '@shared/words';
import { api, errorText } from '../lib/api';
import { go } from '../lib/router';
import { enterMovesOn, useApp, useQuery, useRemembered } from '../lib/state';
import { Combo, type Option } from '../ui/combo';
import { ask, Dialog, toast } from '../ui/dialogs';
import { Button, Check, cx, DateInput, Field, IconButton, Input, Loading, MoneyInput, Notice, NumberInput, Select, TextArea } from '../ui/kit';
import { Attachments } from './DocEditor';
import { GstSelect, LedgerForm, PartyForm, useForm } from './forms';

export interface EntryRequest {
  type: VoucherType;
  id?: number;
  partyId?: number;
  /** The bill being paid. */
  billId?: number;
  ledgerId?: number;
  accountId?: number;
  itemId?: number;
}

/** Entries that open as a panel over the current screen: money, journals and stock corrections. */
export function EntryDialog({ request, onClose }: { request: EntryRequest; onClose: () => void }) {
  const [voucher, setVoucher] = useState<Voucher | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!request.id) return;
    api.vouchers.get(request.id).then(setVoucher, (e) => setError(errorText(e)));
  }, [request.id]);

  if (request.id && !voucher) {
    return <Dialog side title={VOUCHERS[request.type].label} onClose={onClose}>{error ? <Notice tone="bad">{error}</Notice> : <Loading />}</Dialog>;
  }
  const props = { request, voucher, onClose };
  switch (request.type) {
    case 'receipt': case 'payment': return <MoneyForm {...props} />;
    case 'expense': return <ExpenseForm {...props} />;
    case 'contra': return <TransferForm {...props} />;
    case 'journal': return <JournalForm {...props} />;
    case 'stock_adjustment': return <StockForm {...props} />;
    default: return null;
  }
}
interface FormProps { request: EntryRequest; voucher: Voucher | null; onClose: () => void }

/* ------------------------------ Shared parts ------------------------------ */

interface Head { number: string; auto: boolean; date: ISODate | '' }

function useHead(type: VoucherType, v: Voucher | null): Head {
  const { state } = useApp();
  return { number: v?.number ?? '', auto: !v, date: v?.date ?? state.today };
}

function HeadFields({ type, head, onChange, err }: { type: VoucherType; head: Head; onChange: (patch: Partial<Head>) => void; err: (f: string) => string | null }) {
  const next = useQuery(async () => (head.auto && head.date ? api.settings.nextNumber(type, head.date) : ''), [type, head.auto, head.date]);
  return (
    <>
      <Field label="Date" required error={err('date')}><DateInput value={head.date} onChange={(date) => onChange({ date })} /></Field>
      <Field label="Number" error={err('number')} hint={head.auto ? 'Automatic' : undefined}>
        <Input className="mono" value={head.auto ? next.data ?? '' : head.number} maxLength={40} onChange={(e) => onChange({ number: e.target.value, auto: false })} />
      </Field>
    </>
  );
}

function Shell({ type, voucher, title, changed, busy, problem, onSave, onClose, children, width = 680, total }: {
  type: VoucherType; voucher: Voucher | null; title?: string; changed: boolean; busy: boolean; problem: { message: string; field?: string } | null;
  onSave: () => void; onClose: () => void; children: ReactNode; width?: number; total?: Paise;
}) {
  const label = VOUCHERS[type].label;
  const close = async () => {
    if (!changed || (await ask({ title: 'Close without saving?', body: 'What you entered here will be lost.', confirm: 'Close without saving', cancel: 'Keep editing', danger: true }))) onClose();
  };
  return (
    <Dialog side width={width} busy={busy} title={title ?? (voucher ? `Edit ${label.toLowerCase()} ${voucher.number}` : `New ${label.toLowerCase()}`)} onClose={() => void close()} onSave={onSave} footer={
      <>
        {total !== undefined && <span className="foot-total">{inr(total)}</span>}
        <Button onClick={() => void close()}>Cancel</Button>
        <Button kind="primary" busy={busy} onClick={onSave} hint="Ctrl S">Save</Button>
      </>
    }>
      <div onKeyDown={enterMovesOn}>
        {children}
        {problem && <Notice tone="bad">{problem.message}</Notice>}
      </div>
    </Dialog>
  );
}

/** Saves, attaches any chosen files, then closes the panel. */
function useSaver(type: VoucherType, onClose: () => void) {
  const { refresh } = useApp();
  return async (input: VoucherInput, files: string[]): Promise<void> => {
    const saved = await api.vouchers.save(input);
    if (files.length) await api.files.add(saved.id, files).catch((e) => toast.error(`Saved, but the files were not attached: ${errorText(e)}`));
    await refresh();
    onClose();
    toast.ok(`${VOUCHERS[type].label} ${saved.number} saved`, [{ label: 'Open it', run: () => void go(`/view/${saved.id}`) }]);
  };
}

export function useFunds() {
  const { masters } = useApp();
  return useMemo(() => masters.ledgers.filter((l) => ['cash', 'bank', 'bank_od'].includes(l.grp) && l.active)
    .sort((a, b) => Number(a.grp === 'cash') - Number(b.grp === 'cash') || a.name.localeCompare(b.name)), [masters.ledgers]);
}
const fundOptions = (funds: ReturnType<typeof useFunds>) => funds.map((l) => ({ value: String(l.id), label: `${l.name} (${inr(l.balance)})` }));

/** A warning, not a block. New entries only, because a saved entry is already part of the balance. */
function shortOf(account: Ledger | undefined, amount: Paise, isNew: boolean): ReactNode {
  if (!account || !isNew || amount <= 0 || amount <= account.balance || account.grp === 'bank_od') return undefined;
  return (
    <span className="warn-text">
      {account.name} {account.balance < 0 ? 'is already at' : 'only has'} {inr(account.balance)}. {account.grp === 'cash' ? 'Is an entry missing, such as cash taken from the bank?' : 'Is a receipt or the opening balance missing?'}
    </span>
  );
}

const Words = ({ amount }: { amount: Paise }) => (amount > 0 ? <p className="words-line" aria-live="polite">{amountInWords(amount)}</p> : null);

/* ------------------------------ Money in and money out ------------------------------ */

function MoneyForm({ request, voucher: v, onClose }: FormProps) {
  const incoming = request.type === 'receipt';
  const { masters, party: findParty, ledger: findLedger, state } = useApp();
  const funds = useFunds();
  const [lastAccount, rememberAccount] = useRemembered<number>(`account.${request.type}`, 0);
  const [dialog, setDialog] = useState<null | { kind: 'party' | 'ledger'; name: string }>(null);
  const head = useHead(request.type, v);
  const usable = (id: number | null | undefined) => (id && funds.some((l) => l.id === id) ? id : null);
  const f = useForm({
    ...head,
    partyId: v ? v.partyId : request.partyId ?? null, ledgerId: v ? v.ledgerId : request.ledgerId ?? null,
    accountId: v?.accountId ?? usable(request.accountId) ?? usable(lastAccount) ?? funds[0]?.id ?? null,
    amount: v?.amount ?? 0, tds: v?.tds ?? 0, discount: v?.discount ?? 0, mode: v?.mode || PAYMENT_MODES[0], refNo: v?.refNo ?? '', refDate: (v?.refDate ?? '') as ISODate | '',
    narration: v?.narration ?? '', files: [] as string[],
  });
  const d = f.value;
  const party = findParty(d.partyId);
  const [extra, setExtra] = useState(d.tds + d.discount > 0);
  const total = d.amount + d.tds + d.discount;
  const side = incoming ? 'receivable' : 'payable';

  const bills = useQuery<OpenBill[]>(async () => (d.partyId ? api.vouchers.openBills(d.partyId, side, v?.id ?? 0) : []), [d.partyId, side, v?.id]);
  // Amounts set by hand, or null to fill the oldest bills first.
  const [manual, setManual] = useState<Map<number, Paise> | null>(() => (v ? new Map(v.allocations.map((a) => [a.againstId ?? 0, a.amount])) : null));
  useEffect(() => { if (!v || d.partyId !== v.partyId) setManual(null); }, [d.partyId, v]);

  // Paying one particular bill: start with its full balance.
  useEffect(() => {
    if (v || !request.billId || f.changed || !bills.data) return;
    const bill = bills.data.find((b) => b.id === request.billId);
    if (bill) f.setValue((x) => ({ ...x, amount: bill.balance }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bills.data]);

  const applied = useMemo(() => {
    if (manual) return manual;
    const out = new Map<number, Paise>();
    let left = total;
    const list = [...(bills.data ?? [])].sort((a, b) => Number(b.id === request.billId && !!b.id) - Number(a.id === request.billId && !!a.id));
    for (const b of list) {
      const use = Math.min(left, b.balance);
      if (use > 0) out.set(b.id ?? 0, use);
      left -= use;
    }
    return out;
  }, [manual, total, bills.data, request.billId]);
  const used = [...applied.values()].reduce((n, a) => n + a, 0);
  const spare = total - used;

  const options = useMemo<Option<string>[]>(() => {
    const p = masters.parties.filter((x) => x.active || x.id === d.partyId).map((x) => ({
      id: `p${x.id}`, label: x.name, words: `${x.phone} ${x.gstin}`, group: x.kind === 'supplier' ? 'Suppliers' : x.kind === 'customer' ? 'Customers' : 'Customers and suppliers',
      right: x.balance > 0 ? `owes ${inr(x.balance)}` : x.balance < 0 ? `you owe ${inr(-x.balance)}` : undefined,
    }));
    const first = incoming ? 'Suppliers' : 'Customers';
    p.sort((a, b) => Number(a.group === first) - Number(b.group === first) || a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
    const l = masters.ledgers.filter((x) => !x.partyId && (x.active || x.id === d.ledgerId) && !['cash', 'bank', 'bank_od'].includes(x.grp))
      .map((x) => ({ id: `l${x.id}`, label: x.name, sub: undefined, group: GROUPS[x.grp].name }))
      .sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
    return [...p, ...l];
  }, [masters, incoming, d.partyId, d.ledgerId]);

  const saver = useSaver(request.type, onClose);
  const save = () => f.submit(async () => {
    if (d.accountId) rememberAccount(d.accountId);
    await saver({
      id: v?.id, type: request.type, number: d.auto ? '' : d.number, date: d.date, partyId: d.partyId, ledgerId: d.partyId ? null : d.ledgerId, accountId: d.accountId,
      amount: d.amount, tds: party ? d.tds : 0, discount: party ? d.discount : 0, mode: d.mode, refNo: d.refNo, refDate: d.refDate || null, narration: d.narration,
      allocations: party ? [...applied].filter(([, amount]) => amount > 0).map(([id, amount]) => ({ againstId: id || null, amount })) : [],
    }, d.files);
  });
  const chosen = d.partyId ? `p${d.partyId}` : d.ledgerId ? `l${d.ledgerId}` : null;
  const chosenLedger = findLedger(d.ledgerId);

  return (
    <>
      <Shell type={request.type} voucher={v} title={v ? undefined : incoming ? 'Money received' : 'Money paid'} changed={f.changed} busy={f.busy} problem={f.problem} onSave={() => void save()} onClose={onClose} total={d.amount}>
        <div className="grid2">
          <HeadFields type={request.type} head={d} onChange={f.set} err={f.err} />
          <Field label={incoming ? 'Received from' : 'Paid to, or paid for'} required span={2} error={f.err('partyId')}
            hint={chosenLedger ? `${GROUPS[chosenLedger.grp].name}` : incoming ? 'A customer, or another source such as capital, a loan or interest' : 'A supplier, or something else such as GST, drawings or a loan'}
            action={<button type="button" className="link" onClick={() => setDialog({ kind: 'ledger', name: '' })}>New account</button>}>
            <Combo value={chosen} options={options} placeholder="Type a name" autoFocus={!chosen}
              onPick={(o) => f.set(o.id[0] === 'p' ? { partyId: Number(o.id.slice(1)), ledgerId: null } : { ledgerId: Number(o.id.slice(1)), partyId: null, tds: 0, discount: 0 })}
              onCreate={(name) => setDialog({ kind: 'party', name })} createLabel={incoming ? 'Add customer' : 'Add supplier'} />
          </Field>
          <Field label={incoming ? 'Amount received' : 'Amount paid'} required error={f.err('amount')}><MoneyInput className="big" value={d.amount} onChange={(amount) => f.set({ amount })} /></Field>
          <Field label={incoming ? 'Received in' : 'Paid from'} required error={f.err('accountId')} hint={incoming ? undefined : shortOf(findLedger(d.accountId), d.amount, !v)}>
            <Select value={d.accountId ? String(d.accountId) : ''} placeholder="Choose an account" options={fundOptions(funds)}
              onChange={(x) => { const id = Number(x); f.set({ accountId: id, mode: findLedger(id)?.grp === 'cash' ? 'Cash' : d.mode === 'Cash' ? PAYMENT_MODES[0] : d.mode }); }} />
          </Field>
        </div>
        <Words amount={d.amount} />
        <div className="grid3">
          <Field label="How"><Select value={d.mode} onChange={(mode) => f.set({ mode })} options={[...new Set([...PAYMENT_MODES, d.mode])].filter(Boolean).map((m) => ({ value: m, label: m }))} /></Field>
          <Field label={d.mode === 'Cheque' ? 'Cheque no.' : 'Reference no.'} hint={d.mode === 'Cheque' ? undefined : 'UTR or UPI number'}><Input value={d.refNo} onChange={(e) => f.set({ refNo: e.target.value })} /></Field>
          <Field label={d.mode === 'Cheque' ? 'Cheque date' : 'Reference date'}><DateInput value={d.refDate} onChange={(refDate) => f.set({ refDate })} /></Field>
        </div>
        {party && (
          <>
            {extra ? (
              <div className="grid2">
                <Field label={incoming ? 'TDS they deducted' : 'TDS you deducted'} error={f.err('tds')} hint={incoming ? 'Kept as TDS receivable' : 'Kept as TDS payable'}><MoneyInput value={d.tds} onChange={(tds) => f.set({ tds })} /></Field>
                <Field label={incoming ? 'Discount you gave' : 'Discount you got'} error={f.err('discount')}><MoneyInput value={d.discount} onChange={(discount) => f.set({ discount })} /></Field>
              </div>
            ) : <button type="button" className="link" onClick={() => setExtra(true)}>Add TDS or a discount</button>}

            <div className="section-head"><h3>{incoming ? 'Unpaid invoices' : 'Unpaid bills'}</h3>{manual && <Button small icon={Wand2} onClick={() => setManual(null)}>Fill oldest first</Button>}</div>
            {!bills.data ? <Loading /> : bills.data.length === 0 ? <p className="quiet">Nothing is unpaid. This will be kept as an advance for {party.name}.</p> : (
              <div className={cx('table-wrap', f.err('allocations') && 'invalid')}>
                <table className="table compact">
                  <thead><tr><th>{incoming ? 'Invoice' : 'Bill'}</th><th>Date</th><th>Due</th><th className="r">Balance</th><th className="r" style={{ width: 150 }}>Use here</th></tr></thead>
                  <tbody>
                    {bills.data.map((b) => {
                      const key = b.id ?? 0;
                      const use = applied.get(key) ?? 0;
                      return (
                        <tr key={key} className={cx(use > 0 && 'on')}>
                          <td className="strong">{b.number}</td><td>{formatDate(b.date)}</td>
                          <td className={cx(b.dueDate && b.dueDate < state.today && 'bad-text')}>{formatDate(b.dueDate)}</td><td className="r">{money(b.balance)}</td>
                          <td className="r">
                            <MoneyInput aria-label={`Amount for ${b.number}`} value={use} className={cx(use > b.balance && 'bad')}
                              onChange={(amount) => { if (amount === use) return; f.set({}); setManual(new Map([...applied, [key, amount]])); }} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {total > 0 && (
              <p className={cx('spread', spare < 0 && 'bad-text')}>
                {spare === 0 ? <>All of <b>{inr(total)}</b> is used for these bills.</>
                  : spare > 0 ? <><b>{inr(used)}</b> goes to bills, and <b>{inr(spare)}</b> is kept as an advance.</>
                    : <>You have used <b>{inr(-spare)}</b> more than this entry. Reduce the amounts above.</>}
              </p>
            )}
          </>
        )}
        <div className="gap-top"><Field label="Note"><Input value={d.narration} onChange={(e) => f.set({ narration: e.target.value })} /></Field></div>
        <Attachments id={v?.id} files={d.files} onChange={(files) => f.set({ files })} />
      </Shell>
      {dialog?.kind === 'party' && <PartyForm kind={incoming ? 'customer' : 'supplier'} name={dialog.name} onClose={() => setDialog(null)} onSaved={(p) => { setDialog(null); f.set({ partyId: p.id, ledgerId: null }); }} />}
      {dialog?.kind === 'ledger' && <LedgerForm name={dialog.name} grp={incoming ? 'indirect_income' : 'indirect_expenses'} onClose={() => setDialog(null)} onSaved={(l) => { setDialog(null); f.set({ ledgerId: l.id, partyId: null }); }} />}
    </>
  );
}

/* ------------------------------ Expense ------------------------------ */

interface SpendLine { key: number; ledgerId: number | null; name: string; rate: number; gstRate: number }
let spendKey = 1;

function ExpenseForm({ request, voucher: v, onClose }: FormProps) {
  const { masters, state, party: findParty, ledger: findLedger } = useApp();
  const funds = useFunds();
  const [lastAccount, rememberAccount] = useRemembered<number>('account.expense', 0);
  const [dialog, setDialog] = useState<null | { kind: 'ledger'; name: string; line: number } | { kind: 'party'; name: string }>(null);
  const head = useHead('expense', v);
  const start = funds.find((l) => l.id === (request.accountId ?? lastAccount))?.id ?? funds.find((l) => l.grp === 'cash')?.id ?? funds[0]?.id ?? null;
  const f = useForm({
    ...head,
    accountId: v ? v.accountId : start, partyId: v?.partyId ?? request.partyId ?? null, payee: v?.partyName ?? findParty(request.partyId)?.name ?? '',
    mode: v?.mode ?? '', refNo: v?.refNo ?? '', refDate: (v?.refDate ?? '') as ISODate | '', dueDate: (v?.dueDate ?? '') as ISODate | '',
    narration: v?.narration ?? '', gst: !!v && v.cgst + v.sgst + v.igst > 0, itc: v ? v.itc : true, reverseCharge: v?.reverseCharge ?? false,
    lines: (v?.lines.map((l) => ({ key: spendKey++, ledgerId: l.ledgerId, name: l.name === findLedger(l.ledgerId)?.name ? '' : l.name, rate: l.rate * l.qty, gstRate: l.gstRate }))
      ?? [{ key: spendKey++, ledgerId: request.ledgerId ?? null, name: '', rate: 0, gstRate: 0 }]) as SpendLine[],
    files: [] as string[],
  });
  const d = f.value;
  const party = findParty(d.partyId);
  const account = findLedger(d.accountId);
  const heads = useMemo(() => masters.ledgers
    .filter((l) => (l.active || d.lines.some((x) => x.ledgerId === l.id)) && ['direct_expenses', 'indirect_expenses', 'fixed_assets', 'deposits', 'loans_advances'].includes(l.grp) && !l.code)
    .map((l) => ({ id: l.id, label: l.name, group: GROUPS[l.grp].name }))
    .sort((a, b) => Number(a.group !== GROUPS.indirect_expenses.name) - Number(b.group !== GROUPS.indirect_expenses.name) || a.group.localeCompare(b.group) || a.label.localeCompare(b.label)), [masters.ledgers, d.lines]);
  const suppliers = useMemo(() => masters.parties.filter((p) => p.active).map((p) => ({ id: p.id, label: p.name, sub: p.gstin, right: p.kind === 'customer' ? 'Customer' : undefined })), [masters.parties]);

  const home = state.company.stateCode;
  const totals = computeDoc(d.lines.map((l) => ({ hsn: '', qty: 1, rate: l.rate, discountPct: 0, gstRate: d.gst ? l.gstRate : 0 })),
    { mode: taxModeFor(party?.stateCode || home, home, 'regular'), reverseCharge: d.reverseCharge && d.gst });
  const setLine = (key: number, patch: Partial<SpendLine>) => f.set({ lines: d.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) });

  const saver = useSaver('expense', onClose);
  const save = () => f.submit(async () => {
    if (d.accountId) rememberAccount(d.accountId);
    const lines: DocLine[] = d.lines.map((l) => ({
      itemId: null, ledgerId: l.ledgerId, name: l.name, details: '', kind: 'goods', hsn: '', qty: 1, unit: '', rate: l.rate, discountPct: 0, gstRate: d.gst ? l.gstRate : 0,
    }));
    await saver({
      id: v?.id, type: 'expense', number: d.auto ? '' : d.number, date: d.date, accountId: d.accountId, partyId: d.partyId,
      billTo: d.partyId ? null : { ...emptyAddress(), name: d.payee }, mode: d.mode || (account?.grp === 'cash' ? 'Cash' : PAYMENT_MODES[0]),
      refNo: d.refNo, refDate: d.refDate || null, dueDate: d.accountId ? null : d.dueDate || null, narration: d.narration,
      itc: d.gst && d.itc, reverseCharge: d.gst && d.reverseCharge, lines,
    }, d.files);
  });
  const lineError = /^lines\.(\d+)$/.exec(f.problem?.field ?? '');

  return (
    <>
      <Shell type="expense" voucher={v} changed={f.changed} busy={f.busy} problem={f.problem} onSave={() => void save()} onClose={onClose} width={740} total={totals.total}>
        <div className="grid2">
          <HeadFields type="expense" head={d} onChange={f.set} err={f.err} />
        </div>
        <div className="spend" role="table" aria-label="Expenses">
          <div className={cx('spend-row head', d.gst && 'gst')} role="row"><span>Expense</span><span>Description</span>{d.gst && <span>GST</span>}<span className="r">Amount{d.gst ? ' before GST' : ''}</span><span /></div>
          {d.lines.map((l, i) => (
            <div key={l.key} className={cx('spend-row', d.gst && 'gst', lineError && Number(lineError[1]) === i && 'bad')} role="row">
              <Combo value={l.ledgerId} options={heads} placeholder="Rent, fuel, salary..." aria-label={`Expense ${i + 1}`} autoFocus={!v && i === 0}
                onPick={(o) => setLine(l.key, { ledgerId: o.id })} onCreate={(name) => setDialog({ kind: 'ledger', name, line: l.key })} createLabel="Add expense head" />
              <Input aria-label="Description" value={l.name} onChange={(e) => setLine(l.key, { name: e.target.value })} />
              {d.gst && <GstSelect aria-label="GST rate" value={l.gstRate} onChange={(gstRate) => setLine(l.key, { gstRate })} />}
              <NumberInput aria-label="Amount" blankZero fixed decimals={2} value={l.rate} onChange={(rate) => setLine(l.key, { rate })} />
              <IconButton icon={Trash2} size={15} label="Delete row" disabled={d.lines.length === 1} onClick={() => f.set({ lines: d.lines.filter((x) => x.key !== l.key) })} />
            </div>
          ))}
          <Button small kind="ghost" icon={Plus} onClick={() => f.set({ lines: [...d.lines, { key: spendKey++, ledgerId: null, name: '', rate: 0, gstRate: d.gst ? 18 : 0 }] })}>Add another</Button>
        </div>
        <Check checked={d.gst} onChange={(gst) => f.set({ gst, lines: d.lines.map((l) => ({ ...l, gstRate: gst && !l.gstRate ? 18 : l.gstRate })) })}>This bill has GST</Check>
        {d.gst && (
          <div className="sub-card">
            <div className={cx(f.err('itc') && 'invalid')}>
              <Check checked={d.itc} onChange={(itc) => f.set({ itc })} hint="Needs the supplier's GSTIN and bill number">Claim GST credit</Check>
              <Check checked={d.reverseCharge} onChange={(reverseCharge) => f.set({ reverseCharge })} hint="You pay this GST to the government yourself, for example on some freight">Reverse charge</Check>
            </div>
            <p className="spread">Before GST <b>{inr(totals.taxable)}</b>, GST <b>{inr(totals.tax)}</b>{d.reverseCharge ? ' (not added)' : ''}, total <b>{inr(totals.total)}</b></p>
          </div>
        )}
        <div className="grid2">
          <Field label="Paid from" required error={f.err('accountId')} hint={shortOf(account, totals.total, !v)}>
            <Select value={d.accountId ? String(d.accountId) : 'credit'} onChange={(x) => f.set({ accountId: x === 'credit' ? null : Number(x) })}
              options={[...fundOptions(funds), { value: 'credit', label: 'Not paid yet (on credit)' }]} />
          </Field>
          <Field label="Paid to" required={!d.accountId} error={f.err('partyId')} hint={d.partyId ? 'Saved supplier' : d.accountId ? 'Any name, or a saved supplier' : 'Choose a saved supplier'}
            action={<button type="button" className="link" onClick={() => setDialog({ kind: 'party', name: d.partyId ? '' : d.payee })}>New supplier</button>}>
            <Combo freeText value={d.partyId} text={d.payee} options={suppliers} emptyText="Not a saved supplier. The name is kept."
              onText={(payee) => { const hit = masters.parties.find((p) => p.active && p.name.toLowerCase() === payee.trim().toLowerCase()); f.set({ payee, partyId: hit?.id ?? null }); }}
              onPick={(o) => f.set({ partyId: o.id, payee: o.label })} />
          </Field>
          <Field label="Bill no." error={f.err('refNo')}><Input value={d.refNo} onChange={(e) => f.set({ refNo: e.target.value })} /></Field>
          <Field label="Bill date" error={f.err('refDate')}><DateInput value={d.refDate} onChange={(refDate) => f.set({ refDate })} /></Field>
          {d.accountId ? (
            account?.grp !== 'cash' && <Field label="How"><Select value={d.mode || PAYMENT_MODES[0]} onChange={(mode) => f.set({ mode })} options={PAYMENT_MODES.filter((m) => m !== 'Cash').map((m) => ({ value: m, label: m }))} /></Field>
          ) : (
            <Field label="Due date" error={f.err('dueDate')}><DateInput value={d.dueDate || (d.date ? addDays(d.date, party?.creditDays ?? state.prefs.creditDays) : '')} onChange={(dueDate) => f.set({ dueDate })} /></Field>
          )}
          <Field label="Note"><Input value={d.narration} onChange={(e) => f.set({ narration: e.target.value })} /></Field>
        </div>
        <Words amount={totals.total} />
        <Attachments id={v?.id} files={d.files} important onChange={(files) => f.set({ files })} />
      </Shell>
      {dialog?.kind === 'ledger' && (
        <LedgerForm name={dialog.name} grp="indirect_expenses" groups={['indirect_expenses', 'direct_expenses', 'fixed_assets', 'deposits', 'loans_advances']}
          onClose={() => setDialog(null)} onSaved={(l) => { setDialog(null); setLine(dialog.line, { ledgerId: l.id }); }} />
      )}
      {dialog?.kind === 'party' && <PartyForm kind="supplier" name={dialog.name} onClose={() => setDialog(null)} onSaved={(p) => { setDialog(null); f.set({ partyId: p.id, payee: p.name }); }} />}
    </>
  );
}

/* ------------------------------ Transfer ------------------------------ */

function TransferForm({ request, voucher: v, onClose }: FormProps) {
  const funds = useFunds();
  const { ledger } = useApp();
  const head = useHead('contra', v);
  const cash = funds.find((l) => l.grp === 'cash')?.id ?? null;
  const bank = funds.find((l) => l.grp !== 'cash')?.id ?? null;
  const f = useForm({
    ...head, from: v?.accountId ?? request.accountId ?? bank, to: v?.ledgerId ?? (request.accountId === cash ? bank : cash),
    amount: v?.amount ?? 0, refNo: v?.refNo ?? '', narration: v?.narration ?? '', files: [] as string[],
  });
  const d = f.value;
  const saver = useSaver('contra', onClose);
  const save = () => f.submit(() => saver({
    id: v?.id, type: 'contra', number: d.auto ? '' : d.number, date: d.date, accountId: d.from, ledgerId: d.to, amount: d.amount, refNo: d.refNo, narration: d.narration,
  }, d.files));
  const from = ledger(d.from);
  return (
    <Shell type="contra" voucher={v} title={v ? undefined : 'Move money between accounts'} changed={f.changed} busy={f.busy} problem={f.problem} onSave={() => void save()} onClose={onClose} width={580} total={d.amount}>
      {cash && bank && (
        <div className="quick">
          <Button small onClick={() => f.set({ from: bank, to: cash })}>Cash taken out of the bank</Button>
          <Button small onClick={() => f.set({ from: cash, to: bank })}>Cash put into the bank</Button>
        </div>
      )}
      {funds.length < 2 && <Notice tone="warn">You need at least two cash or bank accounts. Add another in Cash &amp; Bank.</Notice>}
      <div className="transfer">
        <Field label="From" required error={f.err('accountId')}><Select value={d.from ? String(d.from) : ''} placeholder="Choose" onChange={(x) => f.set({ from: Number(x) })} options={fundOptions(funds)} /></Field>
        <ArrowRight size={18} aria-hidden />
        <Field label="To" required error={f.err('ledgerId')}><Select value={d.to ? String(d.to) : ''} placeholder="Choose" onChange={(x) => f.set({ to: Number(x) })} options={fundOptions(funds)} /></Field>
      </div>
      <div className="grid2">
        <Field label="Amount" required span={2} error={f.err('amount')} hint={shortOf(from, d.amount, !v)}>
          <MoneyInput className="big" autoFocus value={d.amount} onChange={(amount) => f.set({ amount })} />
        </Field>
        <HeadFields type="contra" head={d} onChange={f.set} err={f.err} />
        <Field label="Reference no."><Input value={d.refNo} onChange={(e) => f.set({ refNo: e.target.value })} /></Field>
        <Field label="Note"><Input value={d.narration} onChange={(e) => f.set({ narration: e.target.value })} /></Field>
      </div>
      <Words amount={d.amount} />
    </Shell>
  );
}

/* ------------------------------ Journal ------------------------------ */

interface JLine { key: number; ledgerId: number | null; debit: Paise; credit: Paise; note: string }
let journalKey = 1;

function JournalForm({ voucher: v, onClose }: FormProps) {
  const { masters } = useApp();
  const [dialog, setDialog] = useState<null | { name: string; line: number }>(null);
  const head = useHead('journal', v);
  const blank = (): JLine => ({ key: journalKey++, ledgerId: null, debit: 0, credit: 0, note: '' });
  const f = useForm({
    ...head, refNo: v?.refNo ?? '', narration: v?.narration ?? '', files: [] as string[],
    lines: v ? v.entries.map((e) => ({ key: journalKey++, ledgerId: e.ledgerId as number | null, debit: e.debit, credit: e.credit, note: e.note })) : [blank(), blank()],
  });
  const d = f.value;
  const debit = d.lines.reduce((n, l) => n + l.debit, 0);
  const credit = d.lines.reduce((n, l) => n + l.credit, 0);
  const gap = debit - credit;
  const options = useMemo(() => masters.ledgers.filter((l) => l.active || d.lines.some((x) => x.ledgerId === l.id)).map((l) => ({ id: l.id, label: l.name, sub: GROUPS[l.grp].name })), [masters.ledgers, d.lines]);
  const setLine = (key: number, patch: Partial<JLine>) => f.set({ lines: d.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) });
  const saver = useSaver('journal', onClose);
  const save = () => f.submit(() => saver({
    id: v?.id, type: 'journal', number: d.auto ? '' : d.number, date: d.date, refNo: d.refNo, narration: d.narration,
    entries: d.lines.map((l) => ({ ledgerId: l.ledgerId ?? 0, debit: l.debit, credit: l.credit, note: l.note })),
  }, d.files));
  const bad = /^entries\.(\d+)$/.exec(f.problem?.field ?? '');

  return (
    <>
      <Shell type="journal" voucher={v} changed={f.changed} busy={f.busy} problem={f.problem} onSave={() => void save()} onClose={onClose} width={820}>
        <div className="grid3">
          <HeadFields type="journal" head={d} onChange={f.set} err={f.err} />
          <Field label="Reference"><Input value={d.refNo} onChange={(e) => f.set({ refNo: e.target.value })} /></Field>
        </div>
        <div className="journal" role="table" aria-label="Journal lines">
          <div className="journal-row head" role="row"><span>Account</span><span>Note</span><span className="r">Debit</span><span className="r">Credit</span><span /></div>
          {d.lines.map((l, i) => (
            <div key={l.key} className={cx('journal-row', bad && Number(bad[1]) === i && 'bad')} role="row">
              <Combo value={l.ledgerId} options={options} placeholder="Choose an account" aria-label={`Account ${i + 1}`} autoFocus={!v && i === 0}
                onPick={(o) => {
                  // The last line fills in whatever is needed to balance.
                  const rest = i === d.lines.length - 1 && !l.debit && !l.credit ? gap : 0;
                  setLine(l.key, { ledgerId: o.id, ...(rest > 0 ? { credit: rest } : rest < 0 ? { debit: -rest } : {}) });
                }}
                onCreate={(name) => setDialog({ name, line: l.key })} createLabel="Add account" />
              <Input aria-label="Note" value={l.note} onChange={(e) => setLine(l.key, { note: e.target.value })} />
              <MoneyInput aria-label="Debit" value={l.debit} onChange={(x) => { if (x !== l.debit) setLine(l.key, { debit: x, credit: x ? 0 : l.credit }); }} />
              <MoneyInput aria-label="Credit" value={l.credit} onChange={(x) => { if (x !== l.credit) setLine(l.key, { credit: x, debit: x ? 0 : l.debit }); }} />
              <IconButton icon={Trash2} size={15} label="Delete row" disabled={d.lines.length <= 2} onClick={() => f.set({ lines: d.lines.filter((x) => x.key !== l.key) })} />
            </div>
          ))}
          <div className="journal-row total"><Button small kind="ghost" icon={Plus} onClick={() => f.set({ lines: [...d.lines, blank()] })}>Add a line</Button><span /><b className="r">{money(debit)}</b><b className="r">{money(credit)}</b><span /></div>
        </div>
        <p className={cx('spread', gap === 0 ? (debit ? 'good-text' : 'quiet') : 'warn-text')}>
          {gap === 0 ? (debit ? 'Debits and credits are equal.' : 'Debits and credits must be equal.') : `${inr(Math.abs(gap))} more ${gap > 0 ? 'credit' : 'debit'} is needed.`}
        </p>
        <Field label="Narration"><TextArea rows={2} value={d.narration} placeholder="What this entry is for" onChange={(e) => f.set({ narration: e.target.value })} /></Field>
        <Attachments id={v?.id} files={d.files} onChange={(files) => f.set({ files })} />
      </Shell>
      {dialog && <LedgerForm name={dialog.name} onClose={() => setDialog(null)} onSaved={(l) => { setDialog(null); setLine(dialog.line, { ledgerId: l.id }); }} />}
    </>
  );
}

/* ------------------------------ Stock correction ------------------------------ */

interface SLine { key: number; itemId: number | null; up: boolean; qty: number; rate: number }
let stockKey = 1;

function StockForm({ request, voucher: v, onClose }: FormProps) {
  const { masters, item: find } = useApp();
  const head = useHead('stock_adjustment', v);
  const f = useForm({
    ...head, narration: v?.narration ?? '', files: [] as string[],
    lines: (v?.lines.map((l) => ({ key: stockKey++, itemId: l.itemId, up: l.qty > 0, qty: Math.abs(l.qty), rate: l.rate }))
      ?? [{ key: stockKey++, itemId: request.itemId ?? null, up: false, qty: 1, rate: 0 }]) as SLine[],
  });
  const d = f.value;
  const options = useMemo(() => masters.items.filter((i) => i.trackStock && (i.active || d.lines.some((l) => l.itemId === i.id))).map((i) => ({ id: i.id, label: i.name, right: `${qtyText(i.qty)} ${i.unit}` })), [masters.items, d.lines]);
  const setLine = (key: number, patch: Partial<SLine>) => f.set({ lines: d.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) });
  const saver = useSaver('stock_adjustment', onClose);
  const save = () => f.submit(() => saver({
    id: v?.id, type: 'stock_adjustment', number: d.auto ? '' : d.number, date: d.date, narration: d.narration,
    lines: d.lines.filter((l) => l.itemId).map((l) => {
      const item = find(l.itemId)!;
      return { itemId: l.itemId, ledgerId: null, name: item.name, details: '', kind: 'goods' as const, hsn: item.hsn, qty: l.up ? l.qty : -l.qty, unit: item.unit, rate: l.up ? l.rate : 0, discountPct: 0, gstRate: 0 };
    }),
  }, d.files));

  return (
    <Shell type="stock_adjustment" voucher={v} title={v ? undefined : 'Correct the stock count'} changed={f.changed} busy={f.busy} problem={f.problem} onSave={() => void save()} onClose={onClose} width={720}>
      <div className="grid2"><HeadFields type="stock_adjustment" head={d} onChange={f.set} err={f.err} /></div>
      {!options.length && <Notice>None of your items are counted yet. Open an item and switch on "Keep count of this item".</Notice>}
      <div className="stock-lines" role="table" aria-label="Items">
        <div className="stock-row head" role="row"><span>Item</span><span>Change</span><span className="r">Quantity</span><span className="r">Cost of one</span><span /></div>
        {d.lines.map((l, i) => (
          <div key={l.key} className="stock-row" role="row">
            <Combo value={l.itemId} options={options} placeholder="Choose an item" aria-label={`Item ${i + 1}`} autoFocus={!v && i === 0 && !l.itemId} onPick={(o) => setLine(l.key, { itemId: o.id })} />
            <Select aria-label="Change" value={l.up ? 'up' : 'down'} onChange={(x) => setLine(l.key, { up: x === 'up' })} options={[{ value: 'down', label: 'Take out' }, { value: 'up', label: 'Add' }]} />
            <NumberInput aria-label="Quantity" decimals={3} value={l.qty} onChange={(qty) => setLine(l.key, { qty })} />
            {l.up ? <NumberInput aria-label="Cost of one unit" blankZero fixed decimals={4} placeholder="Average" value={l.rate} onChange={(rate) => setLine(l.key, { rate })} /> : <span className="quiet r">Average cost</span>}
            <IconButton icon={Trash2} size={15} label="Delete row" disabled={d.lines.length === 1} onClick={() => f.set({ lines: d.lines.filter((x) => x.key !== l.key) })} />
          </div>
        ))}
        <Button small kind="ghost" icon={Plus} onClick={() => f.set({ lines: [...d.lines, { key: stockKey++, itemId: null, up: false, qty: 1, rate: 0 }] })}>Add another item</Button>
      </div>
      <Field label="Reason"><Input value={d.narration} placeholder="Damaged, given as a sample, counted again..." onChange={(e) => f.set({ narration: e.target.value })} /></Field>
      <p className="quiet">Taking stock out increases your cost of sales. No money moves.</p>
    </Shell>
  );
}
