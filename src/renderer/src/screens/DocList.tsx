import { FileDown, FileSpreadsheet, Paperclip, Plus, Search, Truck, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatDate, fyRange } from '@shared/dates';
import { EWAY_DOCS } from '@shared/eway';
import { inr, money } from '@shared/money';
import type { VoucherFilter, VoucherSummary, VoucherType } from '@shared/types';
import { DOC_TYPES, VOUCHERS } from '@shared/vouchers';
import { api, errorText } from '../lib/api';
import { exportReport } from '../lib/exports';
import { go, to, type Route } from '../lib/router';
import { useApp, useHotkeys, useQuery } from '../lib/state';
import { toast } from '../ui/dialogs';
import { Button, Card, Empty, Input, Loading, makePeriod, Notice, Page, PeriodPicker, Segmented, Stat, StatusPill, type Period } from '../ui/kit';
import { useSettled } from '../ui/preview';
import { DataTable, type Column } from '../ui/table';
import { EwayBulk } from './Eway';
import { EntryDialog, type EntryRequest } from './Money';

type Tab = 'all' | 'open' | 'overdue' | 'paid' | 'cancelled';

const HELP: Partial<Record<VoucherType, string>> = {
  invoice: 'Your first invoice takes less than a minute. The date, number, tax and amount in words fill in by themselves.',
  quotation: 'When the customer says yes, turn a quotation into an invoice with one click.',
  proforma: 'A proforma asks for payment before the tax invoice. It does not affect your accounts.',
  challan: 'A challan goes with goods that are sent before the invoice. It does not change stock or accounts.',
  credit_note: 'Use one when goods come back or an invoice was too high. Open the invoice and choose More > Make a credit note.',
  purchase: 'Enter supplier bills here to claim GST credit, update stock and work out gross profit. Attach the bill for your auditor.',
  purchase_order: 'Send an order to your supplier, then turn it into a purchase bill when the goods arrive.',
  debit_note: 'Use one when you send goods back to a supplier.',
  receipt: 'Record money that comes in and match it to invoices.',
  payment: 'Record money that goes out to suppliers, for tax, drawings or anything else.',
  expense: 'Record rent, salaries, fuel and other running costs.',
  contra: 'Record cash deposited in the bank, cash withdrawn, or money moved between accounts.',
  journal: 'Journal entries are for adjustments such as depreciation. Your auditor may ask for these.',
  stock_adjustment: 'Correct your stock count for damage, samples or counting differences.',
};

export function DocList({ route }: { route: Route }) {
  const type = route.parts[1] as VoucherType;
  return VOUCHERS[type] ? <List key={type} type={type} route={route} /> : <Page title="Not found"><Empty title="This list does not exist" /></Page>;
}

function List({ type, route }: { type: VoucherType; route: Route }) {
  const { state, fy } = useApp();
  const meta = VOUCHERS[type];
  const what = meta.label.toLowerCase();
  const isDoc = DOC_TYPES.includes(type);
  const money2 = type === 'receipt' || type === 'payment';
  const [period, setPeriod] = useState<Period>(() => (fy === state.fy ? makePeriod('this_fy') : { preset: 'custom', ...fyRange(fy) }));
  const [tab, setTab] = useState<Tab>((route.query.get('show') as Tab) || 'all');
  const [search, setSearch] = useState(route.query.get('q') ?? '');
  const [selected, setSelected] = useState<Set<string | number>>(new Set());
  const [entry, setEntry] = useState<EntryRequest | null>(route.query.has('new') ? { type } : null);
  const [working, setWorking] = useState(false);
  const [eway, setEway] = useState<number[] | null>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const settled = useSettled(search, 180);

  // The year in the top bar moves the list to that year.
  const lastFy = useRef(fy);
  useEffect(() => {
    if (lastFy.current === fy) return;
    lastFy.current = fy;
    setPeriod(fy === state.fy ? makePeriod('this_fy') : { preset: 'custom', ...fyRange(fy) });
  }, [fy, state.fy]);

  const filter: VoucherFilter = { types: [type], from: period.from, to: period.to, search: settled };
  const { data, error } = useQuery(() => api.vouchers.list(filter), [type, period.from, period.to, settled]);
  useEffect(() => setSelected(new Set()), [type, period, settled, tab]);

  const rows = useMemo(() => (data ?? []).filter((v) => {
    if (tab === 'all') return true;
    if (tab === 'cancelled') return v.status === 'cancelled';
    if (v.status !== 'active') return false;
    if (tab === 'paid') return v.payStatus === 'paid';
    if (tab === 'overdue') return v.payStatus === 'overdue';
    return v.balance > 0;
  }), [data, tab]);
  const active = rows.filter((v) => v.status === 'active');
  const add = (pick: (v: VoucherSummary) => number) => active.reduce((n, v) => n + pick(v), 0);
  const count = (test: (v: VoucherSummary) => boolean) => (data ?? []).filter(test).length;

  const create = () => { if (isDoc) void go(`/new/${type}`); else setEntry({ type }); };
  useHotkeys({ 'ctrl+n': create, 'ctrl+f': () => searchBox.current?.focus() });

  const columns: Column<VoucherSummary>[] = [
    { key: 'number', label: type === 'purchase' ? 'Entry no.' : 'Number', width: 130, sort: (v) => v.number, cell: (v) => <span className="mono strong">{v.number}{v.attachments > 0 && <Paperclip size={12} className="clip" aria-label="Has attachments" />}</span> },
    { key: 'date', label: 'Date', width: 104, sort: (v) => v.date, cell: (v) => formatDate(v.date) },
    {
      key: 'name', label: meta.side === 'sales' || type === 'receipt' ? 'Customer' : type === 'contra' ? 'From and to' : type === 'journal' ? 'Account' : type === 'expense' || type === 'payment' ? 'Paid to' : type === 'stock_adjustment' ? 'Reason' : 'Supplier',
      sort: (v) => v.about, cell: (v) => (
        <span className="cell-2"><span>{v.about || <span className="quiet">No name</span>}</span>{v.narration && v.narration !== v.about && <small>{v.narration}</small>}</span>
      ),
    },
  ];
  if (type === 'purchase' || type === 'expense') columns.push({ key: 'ref', label: 'Bill no.', width: 120, sort: (v) => v.refNo, cell: (v) => v.refNo });
  if (money2) columns.push({ key: 'account', label: type === 'receipt' ? 'Received in' : 'Paid from', width: 170, sort: (v) => v.accountName, cell: (v) => <span className="cell-2"><span>{v.accountName}</span>{(v.mode || v.refNo) && <small>{[v.mode, v.refNo].filter(Boolean).join(', ')}</small>}</span> });
  if (type === 'expense') columns.push({ key: 'account', label: 'Paid from', width: 150, sort: (v) => v.accountName, cell: (v) => v.accountName || <span className="quiet">On credit</span> });
  if (isDoc) {
    columns.push({ key: 'taxable', label: 'Before GST', align: 'right', width: 130, sort: (v) => v.taxable, cell: (v) => money(v.taxable), foot: money(add((v) => v.taxable)) });
    columns.push({ key: 'gst', label: 'GST', align: 'right', width: 116, sort: (v) => v.cgst + v.sgst + v.igst, cell: (v) => money(v.cgst + v.sgst + v.igst), foot: money(add((v) => v.cgst + v.sgst + v.igst)) });
  }
  if (type !== 'stock_adjustment') {
    const amount = (v: VoucherSummary) => (money2 ? v.amount : v.total);
    columns.push({ key: 'total', label: 'Total', align: 'right', width: 136, sort: amount, className: 'strong', cell: (v) => money(amount(v)), foot: money(add(amount)) });
  }
  if (meta.settles) columns.push({ key: 'balance', label: 'Balance', align: 'right', width: 130, sort: (v) => v.balance, cell: (v) => (v.balance ? money(v.balance) : ''), foot: money(add((v) => v.balance)) });
  else if (money2) columns.push({ key: 'balance', label: 'Not yet used', align: 'right', width: 120, sort: (v) => v.balance, cell: (v) => (v.balance > 0 ? money(v.balance) : ''), foot: money(add((v) => Math.max(0, v.balance))) });
  if (meta.settles || isDoc) columns.push({ key: 'status', label: 'Status', width: 112, sort: (v) => (v.status === 'cancelled' ? 'z' : v.payStatus), cell: (v) => <StatusPill status={v.status} pay={v.payStatus} converted={!meta.posts && v.converted} /> });
  else columns.push({ key: 'status', label: '', width: 100, cell: (v) => <StatusPill status={v.status} /> });

  const saveMany = async (format: 'pdf' | 'xlsx') => {
    if (working) return;
    setWorking(true);
    try {
      const r = await api.docs.saveMany([...selected].map(Number), format);
      toast.ok(`${r.count} ${format === 'pdf' ? 'PDF' : 'Excel'} file${r.count === 1 ? '' : 's'} saved`, [{ label: 'Show in folder', run: () => void api.app.reveal(r.last) }]);
      setSelected(new Set());
    } catch (e) { toast.error(errorText(e)); } finally { setWorking(false); }
  };

  const tabs: { value: Tab; label: string; count?: number }[] = [
    { value: 'all', label: 'All' },
    ...(meta.settles ? [
      { value: 'open' as Tab, label: 'Unpaid', count: count((v) => v.balance > 0 && v.status === 'active') },
      { value: 'overdue' as Tab, label: 'Overdue', count: count((v) => v.payStatus === 'overdue') },
      { value: 'paid' as Tab, label: 'Paid' },
    ] : []),
    { value: 'cancelled', label: 'Cancelled', count: count((v) => v.status === 'cancelled') || undefined },
  ];
  const register = type === 'invoice' ? 'sales-register' : type === 'purchase' ? 'purchase-register' : type === 'expense' ? 'expense-register' : null;
  const filtering = tab !== 'all' || settled.trim() !== '';

  return (
    <Page
      title={meta.plural}
      actions={
        <>
          {register && <Button icon={FileSpreadsheet} onClick={() => exportReport(register, period, 'xlsx', state).catch((e) => toast.error(errorText(e)))}>Excel register</Button>}
          <Button kind="primary" icon={Plus} onClick={create} hint={meta.shortcut ?? 'Ctrl N'}>New {what}</Button>
        </>
      }
    >
      <div className="filters">
        <div className="search"><Search size={15} aria-hidden /><Input ref={searchBox} aria-label={`Search ${meta.plural.toLowerCase()}`} placeholder={isDoc ? 'Search name, number or item' : 'Search name, number or note'} value={search} onChange={(e) => setSearch(e.target.value)} />{search && <button type="button" aria-label="Clear search" onClick={() => setSearch('')}><X size={14} /></button>}</div>
        <PeriodPicker value={period} onChange={setPeriod} />
        <Segmented label="Show" value={tab} onChange={setTab} options={tabs} />
      </div>
      {error && <Notice tone="bad">{error}</Notice>}

      {meta.settles && active.length > 0 && (
        <div className="stats">
          <Stat label={type === 'invoice' ? 'Billed' : 'Total'} value={inr(add((v) => v.total))} sub={`${active.length} ${active.length === 1 ? what : meta.plural.toLowerCase()}`} />
          <Stat label={type === 'invoice' ? 'Received' : 'Paid'} value={inr(add((v) => v.settled))} />
          <Stat label="Balance" value={inr(add((v) => v.balance))} tone={active.some((v) => v.payStatus === 'overdue') ? 'bad' : undefined}
            sub={active.some((v) => v.payStatus === 'overdue') ? `${inr(active.filter((v) => v.payStatus === 'overdue').reduce((n, v) => n + v.balance, 0))} overdue` : undefined} />
        </div>
      )}

      {selected.size > 0 && (
        <div className="bulk">
          <b>{selected.size} selected</b>
          <Button small icon={FileDown} busy={working} onClick={() => saveMany('pdf')}>Save PDFs</Button>
          {type !== 'purchase' && <Button small icon={FileSpreadsheet} disabled={working} onClick={() => saveMany('xlsx')}>Save Excel files</Button>}
          {EWAY_DOCS.includes(type) && <Button small icon={Truck} disabled={working} onClick={() => setEway([...selected].map(Number))}>e-Way bill file</Button>}
          <Button small kind="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
        </div>
      )}

      {!data ? <Loading /> : (
        <Card flush>
          <DataTable
            label={meta.plural} columns={columns} rows={rows} rowKey={(v) => v.id} dim={(v) => v.status === 'cancelled'}
            onOpen={(v) => void go(`/view/${v.id}`)} selected={isDoc ? selected : undefined} onSelect={isDoc ? setSelected : undefined}
            empty={filtering || data.length > 0
              ? <Empty title="Nothing matches" action={<Button onClick={() => { setSearch(''); setTab('all'); }}>Show everything</Button>}>Try another search, date range or tab.</Empty>
              : <Empty title={`No ${meta.plural.toLowerCase()} in this period`} action={<Button kind="primary" icon={Plus} onClick={create}>New {what}</Button>}>{HELP[type]}</Empty>}
          />
        </Card>
      )}
      {eway && <EwayBulk ids={eway} onClose={() => setEway(null)} />}
      {entry && <EntryDialog request={entry} onClose={() => { setEntry(null); if (route.query.has('new')) void go(to(`/list/${type}`), { replace: true }); }} />}
    </Page>
  );
}
