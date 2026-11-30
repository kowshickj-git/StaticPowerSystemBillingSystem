import { ArrowDownLeft, ArrowLeft, ArrowLeftRight, ArrowUpRight, Banknote, Landmark, Pencil, Plus, Receipt } from 'lucide-react';
import { useState } from 'react';
import { addDays, formatDate, fyRange, type ISODate } from '@shared/dates';
import { inr, inr0, money } from '@shared/money';
import type { Ledger, VoucherSummary } from '@shared/types';
import { VOUCHERS } from '@shared/vouchers';
import { api, errorText } from '../lib/api';
import { go, goBack, to, type Route } from '../lib/router';
import { useAction, useApp, useQuery } from '../lib/state';
import { ChartCard, RankBars } from '../ui/charts';
import { toast } from '../ui/dialogs';
import { Button, Card, Check, cx, DateInput, Empty, Field, IconButton, Loading, Notice, Page, Select, Stat } from '../ui/kit';
import { LedgerForm } from './forms';
import { EntryDialog, useFunds, type EntryRequest } from './Money';

export function Funds() {
  const { fy, ledger } = useApp();
  const [entry, setEntry] = useState<EntryRequest | null>(null);
  const [form, setForm] = useState<Ledger | 'new' | null>(null);
  const { data: d, error } = useQuery(() => api.dashboard.funds(fy), [fy]);
  if (error) return <Page title="Cash and bank"><Notice tone="bad">{error}</Notice></Page>;
  if (!d) return <Loading />;
  const range = fyRange(fy);
  const lowest = d.forecast.reduce((a, b) => (b.balance < a.balance ? b : a));

  return (
    <Page title="Cash and bank" subtitle={`${inr(d.total)} in total, on ${formatDate(d.asOf)}`} actions={
      <>
        <Button icon={ArrowDownLeft} onClick={() => setEntry({ type: 'receipt' })} hint="F6">Money in</Button>
        <Button icon={ArrowUpRight} onClick={() => setEntry({ type: 'payment' })} hint="F5">Money out</Button>
        <Button icon={Receipt} onClick={() => setEntry({ type: 'expense' })}>Expense</Button>
        <Button icon={ArrowLeftRight} onClick={() => setEntry({ type: 'contra' })} hint="F4">Transfer</Button>
      </>
    }>
      <div className="accounts">
        {d.accounts.map((a) => (
          <Card key={a.id} className="account">
            <div className="account-head">
              <span className="account-icon">{a.grp === 'cash' ? <Banknote size={18} /> : <Landmark size={18} />}</span><b>{a.name}</b>
              <IconButton icon={Pencil} size={14} label={`Edit ${a.name}`} onClick={() => setForm(ledger(a.id) ?? null)} />
            </div>
            <div className={cx('account-balance', a.balance < 0 && 'bad-text')}>{inr(a.balance)}</div>
            <div className="quiet">This month: {inr0(a.monthIn)} in, {inr0(a.monthOut)} out</div>
            {a.balance < 0 && a.grp === 'cash' && <div className="warn-text small-text">Cash cannot be below zero. A receipt, transfer or opening balance may be missing.</div>}
            <div className="account-links">
              <button type="button" className="link" onClick={() => void go(to('/report/ledger', { ledgerId: a.id }))}>Statement</button>
              {a.grp !== 'cash' && <button type="button" className="link" onClick={() => void go(`/reconcile/${a.id}`)}>Match with bank{a.unreconciled > 0 && ` (${a.unreconciled})`}</button>}
            </div>
          </Card>
        ))}
        <button type="button" className="account add" onClick={() => setForm('new')}><Plus size={18} /> Add a bank account</button>
      </div>

      <ChartCard
        title="Money in and out" subtitle={`FY ${fy}. Transfers between your own accounts are left out.`}
        series={[{ name: 'Money in', color: 'var(--series-in)' }, { name: 'Money out', color: 'var(--series-out)' }]}
        bands={d.months.map((m) => ({ key: m.key, label: m.label, short: m.short, values: [m.moneyIn, m.moneyOut], future: m.future }))}
      />

      <div className="cols2">
        <Card title="Where it came from" subtitle={`FY ${fy}`} actions={<Button small onClick={() => void go(to('/report/money-flow', range))}>Fund flow</Button>}>
          <RankBars rows={d.inflows.map((x) => ({ key: x.name, name: x.name, value: x.value }))} empty="No money has come in this year." />
        </Card>
        <Card title="Where it went" subtitle={`FY ${fy}`}>
          <RankBars rows={d.outflows.map((x) => ({ key: x.name, name: x.name, value: x.value }))} empty="No money has gone out this year." />
        </Card>
      </div>

      <Card flush title="Cash forecast" subtitle="Today's balance, plus unpaid invoices and less unpaid bills on their due dates">
        {lowest.balance < 0 && <div className="pad"><Notice tone="warn">If everyone pays on time, you would be short by {inr(-lowest.balance)} ({lowest.label.toLowerCase()}). Regular costs such as rent and salaries are not included.</Notice></div>}
        <table className="table compact">
          <thead><tr><th>When</th><th>Up to</th><th className="r">Expected in</th><th className="r">To be paid</th><th className="r">Balance after</th></tr></thead>
          <tbody>
            <tr><td>Today</td><td>{formatDate(d.asOf)}</td><td /><td /><td className="r strong">{money(d.total)}</td></tr>
            {d.forecast.map((f) => (
              <tr key={f.label}><td>{f.label}</td><td>{formatDate(f.date)}</td><td className="r">{f.expectedIn ? money(f.expectedIn) : ''}</td><td className="r">{f.expectedOut ? money(f.expectedOut) : ''}</td><td className={cx('r strong', f.balance < 0 && 'bad-text')}>{money(f.balance)}</td></tr>
            ))}
          </tbody>
        </table>
      </Card>

      <div className="cols2">
        <DueList title="To collect" list={d.dueIn} empty="No unpaid invoices." onAll={() => void go(to('/list/invoice', { show: 'open' }))} today={d.asOf} onPay={(v) => setEntry({ type: 'receipt', partyId: v.partyId!, billId: v.id })} action="Received" />
        <DueList title="To pay" list={d.dueOut} empty="No unpaid bills." onAll={() => void go(to('/list/purchase', { show: 'open' }))} today={d.asOf} onPay={(v) => setEntry({ type: 'payment', partyId: v.partyId!, billId: v.id })} action="Pay" />
      </div>

      {entry && <EntryDialog request={entry} onClose={() => setEntry(null)} />}
      {form && <LedgerForm ledger={form === 'new' ? undefined : form} grp="bank" groups={form === 'new' ? ['bank', 'bank_od', 'cash'] : undefined} onClose={() => setForm(null)} onSaved={() => setForm(null)} />}
    </Page>
  );
}

export function DueList({ title, list, empty, onAll, onPay, action, today }: {
  title: string; list: VoucherSummary[]; empty: string; onAll: () => void; onPay: (v: VoucherSummary) => void; action: string; today: ISODate;
}) {
  return (
    <Card flush title={title} actions={<Button small onClick={onAll}>Show all</Button>}>
      {list.length === 0 ? <p className="quiet pad">{empty}</p> : (
        <table className="table compact">
          <tbody>
            {list.map((v) => {
              const due = v.dueDate ?? v.date;
              return (
                <tr key={v.id} className="open" tabIndex={0} onClick={(e) => { if (!(e.target as HTMLElement).closest('button')) void go(`/view/${v.id}`); }} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) void go(`/view/${v.id}`); }}>
                  <td><span className="cell-2"><span>{v.partyName}</span><small>{v.type !== 'invoice' && v.refNo ? v.refNo : v.number}</small></span></td>
                  <td className={cx(due < today && 'bad-text')}>{due < today ? `Due ${formatDate(due)}` : formatDate(due)}</td>
                  <td className="r strong">{money(v.balance)}</td>
                  <td className="row-actions">{v.partyId && <Button small onClick={() => onPay(v)}>{action}</Button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Card>
  );
}

/* ------------------------------ Matching with the bank statement ------------------------------ */

export function Reconcile({ route }: { route: Route }) {
  const { state, ledger: find, refresh } = useApp();
  const { run } = useAction();
  const banks = useFunds().filter((l) => l.grp !== 'cash');
  const id = Number(route.parts[1]) || banks[0]?.id || 0;
  const account = find(id);
  const [asOf, setAsOf] = useState<ISODate>(state.today);
  const [matched, setMatched] = useState(false);
  const { data: d, error } = useQuery(() => api.bank.reconcile(id, addDays(asOf, -92), asOf, matched), [id, asOf, matched]);

  const set = async (entryId: number, date: ISODate | null) => {
    try {
      await api.bank.setCleared(entryId, date);
      await refresh();
    } catch (e) { toast.error(errorText(e)); }
  };
  if (!account) return <Page title="Match with bank"><Empty icon={Landmark} title="No bank account yet" action={<Button onClick={() => void go('/funds')}>Go to Cash and bank</Button>} /></Page>;
  const open = d?.entries.filter((e) => !e.clearedOn) ?? [];

  return (
    <Page title="Match with the bank statement" subtitle="Enter the date each entry appears in your bank statement. The bank balance below should then equal your statement."
      back={<IconButton icon={ArrowLeft} label="Back" onClick={() => void goBack('/funds')} />}>
      <div className="filters end">
        <Field label="Account"><Select value={String(id)} onChange={(x) => void go(`/reconcile/${x}`, { replace: true })} options={banks.map((b) => ({ value: String(b.id), label: b.name }))} /></Field>
        <Field label="Statement date"><DateInput value={asOf} onChange={(x) => x && setAsOf(x)} /></Field>
        <Check checked={matched} onChange={setMatched}>Show entries already matched (last 3 months)</Check>
        {open.length > 0 && <Button onClick={() => run(async () => { for (const e of open) await api.bank.setCleared(e.id, e.date); }, `${open.length} entries matched`)}>Match all on their own dates</Button>}
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
      {!d ? <Loading /> : (
        <>
          <div className="stats">
            <Stat label="Balance in your books" value={inr(d.bookBalance)} />
            <Stat label="Deposits not in the bank yet" value={inr(d.notCredited)} sub="Taken off" />
            <Stat label="Payments not in the bank yet" value={inr(d.notDebited)} sub="Added back" />
            <Stat label="Balance in the bank statement" value={inr(d.bankBalance)} sub={`On ${formatDate(asOf)}`} />
          </div>
          <Card flush>
            {d.entries.length === 0 ? <Empty icon={Landmark} title="Everything is matched" /> : (
              <div className="table-wrap">
                <table className="table compact">
                  <thead><tr><th>Date</th><th>Entry</th><th>Name</th><th>Reference</th><th className="r">In</th><th className="r">Out</th><th style={{ width: 250 }}>Date in the bank</th></tr></thead>
                  <tbody>
                    {d.entries.map((e) => (
                      <tr key={e.id} className={cx(e.clearedOn && 'dim')}>
                        <td>{formatDate(e.date)}</td>
                        <td><button type="button" className="link" onClick={() => void go(`/view/${e.voucherId}`)}>{VOUCHERS[e.type].label} {e.number}</button></td>
                        <td>{e.name}</td><td>{[e.refNo, e.mode].filter(Boolean).join(', ')}</td>
                        <td className="r">{e.amount > 0 ? money(e.amount) : ''}</td><td className="r">{e.amount < 0 ? money(-e.amount) : ''}</td>
                        <td><div className="match"><DateInput aria-label={`Bank date for ${e.number}`} value={e.clearedOn ?? ''} min={e.date} onChange={(x) => { if (!x || x >= e.date) void set(e.id, x || null); }} />
                          {!e.clearedOn && <Button small onClick={() => void set(e.id, e.date)}>Same day</Button>}</div></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </Page>
  );
}
