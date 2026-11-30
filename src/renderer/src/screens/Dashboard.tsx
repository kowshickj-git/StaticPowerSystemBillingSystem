import { CheckCircle2, Circle, FileSpreadsheet, FileText, Plus, TriangleAlert, X } from 'lucide-react';
import { useState } from 'react';
import { addDays, formatDate, formatDateLong, fyRange } from '@shared/dates';
import { inr, inr0, inrShort, money, qtyText } from '@shared/money';
import { api, errorText } from '../lib/api';
import { exportReport } from '../lib/exports';
import { go, to } from '../lib/router';
import { useAction, useApp, useQuery } from '../lib/state';
import { ChartCard, RankBars } from '../ui/charts';
import { toast } from '../ui/dialogs';
import { Button, Card, cx, Empty, IconButton, Loading, Notice, Page, Stat, StatusPill } from '../ui/kit';
import { EntryDialog, type EntryRequest } from './Money';
import { DueList } from './Funds';

const percent = (part: number, whole: number): string => (whole ? `${((part / whole) * 100).toFixed(1)}%` : '0%');

export function Dashboard() {
  const { state, fy, masters } = useApp();
  const [entry, setEntry] = useState<EntryRequest | null>(null);
  const { data: d, error } = useQuery(() => api.dashboard.get(fy), [fy]);
  if (error && !d) return <Page title="Dashboard"><Notice tone="bad">{error}</Notice></Page>;
  if (!d) return <Loading />;

  const range = fyRange(fy);
  const t = d.totals;
  const current = fy === state.fy;
  const change = d.month.billed - d.month.lastMonthBilled;
  const yearChange = d.lastYearTurnover ? ((t.turnover - d.lastYearTurnover) / d.lastYearTurnover) * 100 : null;
  const broughtIn = t.turnover - d.months.reduce((n, m) => n + m.turnover, 0);
  const save = (format: 'xlsx' | 'pdf') => exportReport('monthly-summary', range, format, state).catch((e) => toast.error(errorText(e)));
  const open = (id: string) => () => void go(to(`/report/${id}`, range));
  // With no purchases or stock entered, every rupee of sales looks like profit.
  const noCosts = t.turnover > 0 && t.purchases === 0 && d.stockValue === 0 && Math.abs(t.grossProfit - t.turnover) < 1;
  const alerts = [
    noCosts && { text: 'Gross profit is the same as sales because no purchases are entered yet. Add your purchase bills and opening stock to see the real profit.', label: 'Add a purchase bill', run: () => void go('/new/purchase') },
    d.negativeStock > 0 && { text: `${d.negativeStock} item${d.negativeStock === 1 ? ' was' : 's were'} sold without a purchase entry, so gross profit may look too high.`, label: 'Show items', run: () => void go(to('/items', { show: 'low' })) },
    ...masters.ledgers.filter((l) => l.grp === 'cash' && l.balance < 0).map((l) => ({ text: `${l.name} is at ${inr(l.balance)}, but cash cannot be below zero. An entry or opening balance may be missing.`, label: 'Show it', run: () => void go('/funds') })),
    d.ewayDue.length > 0 && {
      text: d.ewayDue.length === 1
        ? `${d.ewayDue[0].number} for ${d.ewayDue[0].name}: goods worth ${inr0(d.ewayDue[0].value)} need an e-Way bill before they leave.`
        : `${d.ewayDue.length} documents have goods that need an e-Way bill before they leave.`,
      label: d.ewayDue.length === 1 ? 'Open it' : 'Show them',
      run: () => void go(d.ewayDue.length === 1 ? `/view/${d.ewayDue[0].id}` : to('/report/eway-bills', { from: addDays(state.today, -7), to: state.today })),
    },
    d.missingBills > 0 && { text: `${d.missingBills} purchase or expense entr${d.missingBills === 1 ? 'y has' : 'ies have'} no bill attached for the auditor.`, label: 'Show them', run: open('missing-bills') },
  ].filter((a) => !!a);

  return (
    <Page
      title="Dashboard" subtitle={`${formatDateLong(state.today)}  ·  ${current ? 'this financial year' : 'financial year'} ${fy}`}
      actions={
        <>
          <Button icon={Plus} hint="F6" onClick={() => setEntry({ type: 'receipt' })}>Money in</Button>
          <Button icon={Plus} hint="F9" onClick={() => void go('/new/purchase')}>Purchase</Button>
          <Button kind="primary" icon={Plus} hint="F8" onClick={() => void go('/new/invoice')}>New invoice</Button>
        </>
      }
    >
      {!state.prefs.hideGettingStarted && !state.demo && <GettingStarted setup={d.setup} />}

      <div className="stats main">
        <Stat label={`Billed in ${d.month.label}`} value={inr0(d.month.billed)} onClick={() => void go('/list/invoice')}
          sub={<>{d.month.invoices} invoice{d.month.invoices === 1 ? '' : 's'}, with GST{d.month.lastMonthBilled !== 0 && <span className="delta">{change >= 0 ? '▲' : '▼'} {inrShort(Math.abs(change))} from {d.month.lastMonthLabel}</span>}</>} />
        <Stat label={`Turnover, FY ${fy}`} value={inr0(t.turnover)} onClick={open('sales-register')}
          sub={<>Before GST{yearChange !== null && <span className={cx('delta', yearChange >= 0 ? 'good-text' : 'bad-text')}>{yearChange >= 0 ? '▲' : '▼'} {Math.abs(yearChange).toFixed(1)}% on last year</span>}</>} />
        <Stat label="Gross profit" value={inr0(t.grossProfit)} tone={t.grossProfit < 0 ? 'bad' : undefined} onClick={open('profit-loss')} sub={noCosts ? <span className="warn-text">No purchases entered yet</span> : `${percent(t.grossProfit, t.turnover)} of turnover`} />
        <Stat label="Net profit" value={inr0(t.netProfit)} tone={t.netProfit < 0 ? 'bad' : undefined} onClick={open('profit-loss')} sub={noCosts ? <span className="warn-text">No purchases entered yet</span> : `After ${inr0(t.grossProfit - t.netProfit)} of other costs`} />
      </div>
      <div className="stats">
        <Stat label="Customers owe you" value={inr0(d.receivable)} onClick={open('receivables')} sub={d.overdueCount > 0 ? <span className="bad-text">{inr0(d.overdue)} overdue ({d.overdueCount})</span> : 'Nothing overdue'} />
        <Stat label="You owe suppliers" value={inr0(d.payable)} onClick={open('payables')} />
        <Stat label="Cash and bank" value={inr0(d.fundsTotal)} tone={d.fundsTotal < 0 ? 'bad' : undefined} onClick={() => void go('/funds')} sub={d.funds.slice(0, 2).map((f) => `${f.name} ${inrShort(f.balance)}`).join(', ')} />
        <Stat label={d.gstDue >= 0 ? 'GST to pay' : 'GST credit in hand'} value={inr0(Math.abs(d.gstDue))} onClick={open('gstr3b')} sub="From your books" />
        <Stat label="Stock value" value={inr0(d.stockValue)} onClick={() => void go('/items')} sub={d.lowStock.length ? <span className="warn-text">{d.lowStock.length} to reorder</span> : undefined} />
      </div>

      {alerts.map((a) => <Notice key={a.text} tone="warn" action={<Button small onClick={a.run}>{a.label}</Button>}><TriangleAlert size={15} className="inline" /> {a.text}</Notice>)}

      <div className="cols2 wide-left">
        <ChartCard title="Sales and purchases" subtitle="Each month, before GST"
          series={[{ name: 'Sales', color: 'var(--series-1)' }, { name: 'Purchases', color: 'var(--series-2)' }]}
          bands={d.months.map((m) => ({ key: m.key, label: m.label, short: m.short, values: [m.turnover, m.purchases], future: m.future }))} />
        <ChartCard title="Gross profit" subtitle="Each month, after stock changes" height={262}
          series={[{ name: 'Gross profit', color: 'var(--series-3)' }]}
          bands={d.months.map((m) => ({ key: m.key, label: m.label, short: m.short, values: [m.grossProfit], future: m.future }))} />
      </div>

      <Card flush title={`Month by month, FY ${fy}`} subtitle="Billed includes GST. All the other figures are before GST, and credit notes are taken off."
        actions={<><Button small icon={FileSpreadsheet} onClick={() => save('xlsx')}>Excel</Button><Button small icon={FileText} onClick={() => save('pdf')}>PDF</Button></>}>
        <div className="table-wrap">
          <table className="table compact">
            <thead><tr><th>Month</th><th className="r">Invoices</th><th className="r">Billed</th><th className="r">Turnover</th><th className="r">Purchases</th><th className="r">Expenses</th><th className="r">Gross profit</th><th className="r">Gross %</th><th className="r">Net profit</th></tr></thead>
            <tbody>
              {broughtIn !== 0 && <tr className="dim"><td>Opening figures</td><td /><td /><td className="r">{money(broughtIn)}</td><td /><td /><td /><td /><td /></tr>}
              {d.months.map((m) => {
                const empty = m.future && !m.invoices && !m.turnover && !m.purchases && !m.expenses;
                return (
                  <tr key={m.key} className={cx(empty && 'dim', m.label === d.month.label && current && 'now')}>
                    <td>{m.label}</td>
                    {empty ? <td colSpan={8} /> : (
                      <>
                        <td className="r">{m.invoices}</td><td className="r">{money(m.billed)}</td><td className="r strong">{money(m.turnover)}</td><td className="r">{money(m.purchases)}</td><td className="r">{money(m.expenses)}</td>
                        <td className={cx('r strong', m.grossProfit < 0 && 'bad-text')}>{money(m.grossProfit)}</td><td className="r">{m.turnover ? percent(m.grossProfit, m.turnover) : ''}</td><td className={cx('r', m.netProfit < 0 && 'bad-text')}>{money(m.netProfit)}</td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
            <tfoot><tr><td>Year</td><td className="r">{t.invoices}</td><td className="r">{money(t.billed)}</td><td className="r">{money(t.turnover)}</td><td className="r">{money(t.purchases)}</td><td className="r">{money(t.expenses)}</td><td className="r">{money(t.grossProfit)}</td><td className="r">{percent(t.grossProfit, t.turnover)}</td><td className="r">{money(t.netProfit)}</td></tr></tfoot>
          </table>
        </div>
      </Card>

      <div className="cols2">
        <DueList title="Overdue invoices" list={d.overdueBills} today={state.today} empty="Nothing is overdue." action="Received"
          onAll={() => void go(to('/list/invoice', { show: 'overdue' }))} onPay={(v) => setEntry({ type: 'receipt', partyId: v.partyId!, billId: v.id })} />
        <Card flush title="Latest invoices" actions={<Button small onClick={() => void go('/list/invoice')}>Show all</Button>}>
          {d.recent.length === 0 ? <Empty title="No invoices yet" action={<Button kind="primary" icon={Plus} onClick={() => void go('/new/invoice')}>New invoice</Button>} /> : (
            <table className="table compact">
              <tbody>
                {d.recent.map((v) => (
                  <tr key={v.id} className="open" tabIndex={0} onClick={() => void go(`/view/${v.id}`)} onKeyDown={(e) => { if (e.key === 'Enter') void go(`/view/${v.id}`); }}>
                    <td><span className="cell-2"><span className="mono strong">{v.number}</span><small>{v.partyName}</small></span></td>
                    <td>{formatDate(v.date)}</td><td className="r strong">{money(v.total)}</td><td><StatusPill status={v.status} pay={v.payStatus} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        <Card title="Best customers" subtitle={`FY ${fy}, before GST`} actions={<Button small onClick={open('customer-sales')}>Show all</Button>}>
          <RankBars empty="Your best customers will appear here." rows={d.topCustomers.map((c) => ({ key: String(c.id), name: c.name, value: c.value, onClick: c.id ? () => void go(`/party/${c.id}`) : undefined }))} />
        </Card>
        <Card title="Best sellers" subtitle={`FY ${fy}, before GST`} actions={<Button small onClick={open('item-sales')}>Show all</Button>}>
          <RankBars empty="Your best-selling items will appear here." rows={d.topItems.map((i) => ({ key: i.name, name: i.name, note: `${qtyText(i.qty)} sold`, value: i.value }))} />
        </Card>
      </div>

      {d.lowStock.length > 0 && (
        <Card title="Time to reorder">
          <ul className="plain-list">{d.lowStock.map((i) => <li key={i.id}><button type="button" className="link" onClick={() => void go(`/item/${i.id}`)}>{i.name}</button><span><b>{qtyText(i.qty)}</b> {i.unit} left <span className="quiet">(reorder at {qtyText(i.reorderLevel)})</span></span></li>)}</ul>
        </Card>
      )}
      {entry && <EntryDialog request={entry} onClose={() => setEntry(null)} />}
    </Page>
  );
}

/* ------------------------------ First steps ------------------------------ */

function GettingStarted({ setup }: { setup: { signature: boolean; logo: boolean; openingBalances: boolean; numberChecked: boolean; auditor: boolean } }) {
  const { state } = useApp();
  const { run } = useAction();
  const next = useQuery(() => api.settings.nextNumber('invoice', state.today), [state.today]);
  const steps = [
    { done: !!state.bank, title: 'Add your bank account', text: 'It prints on your invoices and keeps your bank balance.', go: '/funds' },
    { done: setup.numberChecked, title: 'Check your next invoice number', text: `It is set to ${next.data ?? '...'}. If you have already used that number, change it before you bill.`, go: '/settings/numbers' },
    { done: setup.signature, title: 'Add your stamp and signature', text: 'Use a photo or scan. The paper background can be removed for you.', go: '/settings/signature' },
    { done: setup.logo, optional: true, title: 'Add your logo', text: 'It appears on your invoices. This is optional.', go: '/settings/company' },
    { done: setup.openingBalances, title: 'Enter opening balances', text: `Bank, cash, capital and unpaid amounts on ${formatDate(state.prefs.booksFrom)}.`, go: '/openings' },
    { done: false, optional: true, title: "Bring in this year's earlier invoices", text: 'Import them from Excel so the yearly turnover is complete.', go: '/settings/import' },
    { done: setup.auditor, title: "Add your auditor's email", text: 'So you can send them the auditor pack in one click.', go: '/settings/auditor' },
  ];
  const left = steps.filter((s) => !s.done && !s.optional).length;
  return (
    <Card className="start" title={left ? 'Set up your books' : 'Your books are set up'} subtitle={left ? `${left} step${left === 1 ? '' : 's'} left. You can start billing now and finish these later.` : 'You can hide this now.'}
      actions={<IconButton icon={X} label="Hide this list" onClick={() => run(() => api.settings.savePrefs({ hideGettingStarted: true }))} />}>
      <ul className="steps">
        {steps.map((s) => (
          <li key={s.title} className={cx(s.done && 'done')}>
            <button type="button" onClick={() => void go(s.go)}>
              {s.done ? <CheckCircle2 size={18} /> : <Circle size={18} />}<span><b>{s.title}</b><small>{s.done ? 'Done' : s.text}</small></span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

