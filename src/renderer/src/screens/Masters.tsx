import { ArrowLeft, ChevronDown, FileDown, FileSpreadsheet, MoreVertical, PackageOpen, Pencil, Plus, Search, SlidersHorizontal, Trash2, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { GROUPS, rootGroup, type GroupCode } from '@shared/accounts';
import { formatDate } from '@shared/dates';
import { stateName } from '@shared/gst';
import { inr, inr0, money, qtyText, rateText, type Paise } from '@shared/money';
import type { Item, Ledger, Party, VoucherSummary, VoucherType } from '@shared/types';
import { VOUCHER_TYPES, VOUCHERS } from '@shared/vouchers';
import { api, errorText } from '../lib/api';
import { exportReport } from '../lib/exports';
import { go, goBack, to, useDirty, type Route } from '../lib/router';
import { enterMovesOn, useAction, useApp, useHotkeys, useQuery } from '../lib/state';
import { ask, toast } from '../ui/dialogs';
import { Button, Card, Check, cx, Empty, IconButton, Input, Loading, Menu, MoneyInput, Notice, Page, Segmented, Select, Stat, StatusPill } from '../ui/kit';
import { DataTable, type Column } from '../ui/table';
import { ItemForm, LedgerForm, PartyForm } from './forms';
import { EntryDialog, type EntryRequest } from './Money';

const SearchBox = ({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) => (
  <div className="search"><Search size={15} aria-hidden /><Input aria-label={label} placeholder={label} value={value} onChange={(e) => onChange(e.target.value)} /></div>
);
const has = (query: string, ...texts: string[]): boolean => {
  const hay = texts.join(' ').toLowerCase();
  return query.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
};

/* ------------------------------ Customers and suppliers ------------------------------ */

export function Parties({ route }: { route: Route }) {
  const { masters, state } = useApp();
  const customers = route.parts[0] === 'customers';
  const [query, setQuery] = useState('');
  const [show, setShow] = useState<'all' | 'due' | 'hidden'>('all');
  const [form, setForm] = useState<Party | 'new' | null>(route.query.has('new') ? 'new' : null);
  const word = customers ? 'customer' : 'supplier';
  const owed = (p: Party): Paise => (customers ? p.balance : -p.balance);

  const list = masters.parties.filter((p) => p.kind === 'both' || p.kind === word);
  const rows = list.filter((p) => (show === 'hidden' ? !p.active : p.active) && (show !== 'due' || owed(p) > 0) && has(query, p.name, p.phone, p.gstin, p.city, p.contact));
  useHotkeys({ 'ctrl+n': () => setForm('new') });

  const columns: Column<Party>[] = [
    { key: 'name', label: 'Name', sort: (p) => p.name, cell: (p) => <span className="cell-2"><span className="strong">{p.name}</span>{p.contact && <small>{p.contact}</small>}</span> },
    { key: 'gstin', label: 'GSTIN', width: 170, cell: (p) => <span className="mono">{p.gstin || <span className="quiet">Not registered</span>}</span> },
    { key: 'place', label: 'Place', width: 190, sort: (p) => p.city || stateName(p.stateCode), cell: (p) => [p.city, stateName(p.stateCode)].filter(Boolean).join(', ') },
    { key: 'phone', label: 'Phone', width: 150, cell: (p) => p.phone },
    {
      key: 'balance', label: customers ? 'They owe you' : 'You owe them', align: 'right', width: 170, sort: owed,
      cell: (p) => (owed(p) > 0 ? <b>{money(owed(p))}</b> : owed(p) < 0 ? <span className="quiet">{money(-owed(p))} advance</span> : <span className="quiet">0.00</span>),
      foot: money(rows.reduce((n, p) => n + Math.max(0, owed(p)), 0)),
    },
  ];

  return (
    <Page title={customers ? 'Customers' : 'Suppliers'} actions={
      <>
        <Button icon={FileSpreadsheet} onClick={() => exportReport(customers ? 'receivables' : 'payables', { from: state.today, to: state.today }, 'xlsx', state).catch((e) => toast.error(errorText(e)))}>{customers ? 'Receivables' : 'Payables'} in Excel</Button>
        <Button kind="primary" icon={Plus} hint="Ctrl N" onClick={() => setForm('new')}>New {word}</Button>
      </>
    }>
      <div className="filters">
        <SearchBox value={query} onChange={setQuery} label={`Search ${word}s by name, phone, GSTIN or city`} />
        <Segmented label="Show" value={show} onChange={setShow} options={[
          { value: 'all', label: 'All' }, { value: 'due', label: customers ? 'Owe you money' : 'To be paid', count: list.filter((p) => p.active && owed(p) > 0).length },
          { value: 'hidden', label: 'Hidden', count: list.filter((p) => !p.active).length || undefined },
        ]} />
      </div>
      <Card flush>
        <DataTable label={customers ? 'Customers' : 'Suppliers'} columns={columns} rows={rows} rowKey={(p) => p.id} onOpen={(p) => void go(`/party/${p.id}`)}
          empty={<Empty icon={Users} title={query || show !== 'all' ? 'Nothing matches' : `No ${word}s yet`} action={!query && show === 'all' && <Button kind="primary" icon={Plus} onClick={() => setForm('new')}>New {word}</Button>}>
            {query || show !== 'all' ? 'Try another search or tab.' : `Add one here, while making ${customers ? 'an invoice' : 'a purchase entry'}, or from Excel in Settings.`}
          </Empty>} />
      </Card>
      {form && <PartyForm kind={word} party={form === 'new' ? undefined : form} onClose={() => setForm(null)} onSaved={(p) => { setForm(null); void go(`/party/${p.id}`); }} />}
    </Page>
  );
}

export function PartyPage({ route }: { route: Route }) {
  const { party: find, state } = useApp();
  const id = Number(route.parts[1]);
  const party = find(id);
  const { run } = useAction();
  const [form, setForm] = useState(false);
  const [entry, setEntry] = useState<EntryRequest | null>(null);
  const [tab, setTab] = useState<'all' | 'open'>('all');
  const list = useQuery<VoucherSummary[]>(() => api.vouchers.list({ types: VOUCHER_TYPES, partyId: id }), [id]);

  if (!party) return <Page title="Not found"><Empty title="This customer or supplier no longer exists" action={<Button onClick={() => void go('/customers')}>Show customers</Button>} /></Page>;
  const sells = party.kind !== 'supplier';
  const buys = party.kind !== 'customer';
  const rows = (list.data ?? []).filter((v) => tab === 'all' || (v.status === 'active' && v.balance > 0));
  const active = (list.data ?? []).filter((v) => v.status === 'active');
  const total = (types: VoucherType[], minus: VoucherType[]) => active.reduce((n, v) => n + (types.includes(v.type) ? v.taxable : minus.includes(v.type) ? -v.taxable : 0), 0);
  const overdue = active.filter((v) => v.payStatus === 'overdue').reduce((n, v) => n + v.balance, 0);
  const statement = { from: state.prefs.booksFrom, to: state.today, partyId: party.id };

  const remove = async () => {
    if (!(await ask({ title: `Delete ${party.name}?`, body: 'You can only delete a name that has no entries.', confirm: 'Delete', danger: true }))) return;
    await run(async () => { await api.masters.removeParty(id); await go(sells ? '/customers' : '/suppliers', { replace: true, force: true }); }, `${party.name} deleted`);
  };

  return (
    <Page
      back={<IconButton icon={ArrowLeft} label="Back" onClick={() => void goBack(sells ? '/customers' : '/suppliers')} />}
      title={<>{party.name}{!party.active && <span className="pill off"><i />Hidden</span>}</>}
      subtitle={[party.kind === 'both' ? 'Customer and supplier' : sells ? 'Customer' : 'Supplier', party.gstin, party.phone].filter(Boolean).join('  ·  ')}
      actions={
        <>
          <Button icon={Pencil} onClick={() => setForm(true)}>Edit</Button>
          <Button icon={FileDown} onClick={() => exportReport('statement', statement, 'pdf', state).catch((e) => toast.error(errorText(e)))}>Statement PDF</Button>
          {sells && <Button icon={Plus} onClick={() => setEntry({ type: 'receipt', partyId: id })}>Money received</Button>}
          {!sells && <Button icon={Plus} onClick={() => setEntry({ type: 'payment', partyId: id })}>Pay</Button>}
          <Button kind="primary" icon={Plus} onClick={() => void go(to(`/new/${sells ? 'invoice' : 'purchase'}`, { party: id }))}>New {sells ? 'invoice' : 'purchase bill'}</Button>
          <Menu label="More" items={[
            sells && { label: 'New quotation', run: () => void go(to('/new/quotation', { party: id })) },
            sells && buys && { label: 'New purchase bill', run: () => void go(to('/new/purchase', { party: id })) },
            sells && { label: 'Money paid', run: () => setEntry({ type: 'payment', partyId: id }) },
            !sells && { label: 'Money received', run: () => setEntry({ type: 'receipt', partyId: id }) },
            { label: 'Open the statement', run: () => void go(to('/report/statement', { partyId: id })) },
            { label: 'Delete', icon: Trash2, danger: true, line: true, run: () => void remove() },
          ]}>{(p) => <IconButton {...p} icon={MoreVertical} label="More" className="boxed" />}</Menu>
        </>
      }
    >
      <div className="stats">
        <Stat label={party.balance >= 0 ? 'They owe you' : sells && !buys ? 'Their advance with you' : 'You owe them'} value={inr(Math.abs(party.balance))} sub={overdue ? <span className="bad-text">{inr(overdue)} overdue</span> : undefined} />
        {sells && <Stat label="Total sales (before GST)" value={inr0(total(['invoice'], ['credit_note']))} sub={`${active.filter((v) => v.type === 'invoice').length} invoices`} />}
        {buys && <Stat label="Total purchases (before GST)" value={inr0(total(['purchase'], ['debit_note']))} sub={`${active.filter((v) => v.type === 'purchase').length} bills`} />}
        <Stat label="Credit period" value={`${party.creditDays ?? state.prefs.creditDays} days`} sub={party.creditLimit ? `Limit ${inr0(party.creditLimit)}` : 'No credit limit'} />
      </div>
      <div className="split">
        <Card flush title="Entries" actions={<Segmented label="Show" value={tab} onChange={setTab} options={[{ value: 'all', label: 'All' }, { value: 'open', label: 'Open' }]} />}>
          {!list.data ? <Loading /> : (
            <DataTable<VoucherSummary> label="Entries" rows={rows} rowKey={(v) => v.id} onOpen={(v) => void go(`/view/${v.id}`)} dim={(v) => v.status === 'cancelled'}
              empty={<Empty title={tab === 'open' ? 'Nothing is open' : 'No entries yet'} />}
              columns={[
                { key: 'date', label: 'Date', width: 104, sort: (v) => v.date, cell: (v) => formatDate(v.date) },
                { key: 'type', label: 'Type', width: 140, sort: (v) => v.type, cell: (v) => VOUCHERS[v.type].label },
                { key: 'number', label: 'Number', sort: (v) => v.number, cell: (v) => <span className="mono strong">{v.number}</span> },
                { key: 'total', label: 'Amount', align: 'right', width: 130, sort: (v) => v.total, cell: (v) => money(v.total) },
                { key: 'balance', label: 'Open', align: 'right', width: 120, sort: (v) => v.balance, cell: (v) => (v.balance > 0 ? money(v.balance) : '') },
                { key: 'status', label: 'Status', width: 112, cell: (v) => <StatusPill status={v.status} pay={v.payStatus} converted={!VOUCHERS[v.type].posts && v.converted} /> },
              ]} />
          )}
        </Card>
        <div>
          <Card title="Details">
            <dl className="facts wide">
              {([['Address', [party.address, [party.city, party.pincode].filter(Boolean).join(' - ')].filter(Boolean).join('\n')], ['State', stateName(party.stateCode)], ['GSTIN', party.gstin], ['PAN', party.pan], ['Contact', party.contact], ['Phone', party.phone], ['Email', party.email],
                ['Opening balance', party.opening ? `${inr(Math.abs(party.opening))} ${party.opening > 0 ? 'owed to you' : 'owed by you'}` : '']] as const)
                .filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd className="pre">{value}</dd></div>)}
            </dl>
          </Card>
          {party.shipping.length > 0 && <Card title="Delivery addresses">{party.shipping.map((s, i) => <p key={i} className="pre"><b>{s.name}</b>{`\n${[s.address, [s.city, s.pincode].filter(Boolean).join(' - ')].filter(Boolean).join('\n')}`}</p>)}</Card>}
          {party.notes && <Card title="Notes"><p className="pre">{party.notes}</p></Card>}
        </div>
      </div>
      {form && <PartyForm kind={party.kind} party={party} onClose={() => setForm(false)} onSaved={() => setForm(false)} />}
      {entry && <EntryDialog request={entry} onClose={() => setEntry(null)} />}
    </Page>
  );
}

/* ------------------------------ Items and stock ------------------------------ */

export function Items({ route }: { route: Route }) {
  const { masters, state } = useApp();
  const [query, setQuery] = useState('');
  const [show, setShow] = useState<'all' | 'low' | 'hidden'>((route.query.get('show') as 'low') || 'all');
  const [form, setForm] = useState<Item | 'new' | null>(route.query.has('new') ? 'new' : null);
  const [entry, setEntry] = useState<EntryRequest | null>(null);
  const isLow = (i: Item) => i.trackStock && (i.qty < 0 || (i.reorderLevel > 0 && i.qty <= i.reorderLevel));
  const rows = masters.items.filter((i) => (show === 'hidden' ? !i.active : i.active) && (show !== 'low' || isLow(i)) && has(query, i.name, i.hsn, i.category, i.sku));
  const tracked = masters.items.filter((i) => i.trackStock);
  const value = tracked.reduce((n, i) => n + i.value, 0);
  useHotkeys({ 'ctrl+n': () => setForm('new') });

  const columns: Column<Item>[] = [
    { key: 'name', label: 'Item', sort: (i) => i.name, cell: (i) => <span className="cell-2"><span className="strong">{i.name}</span>{i.category && <small>{i.category}</small>}</span> },
    { key: 'hsn', label: 'HSN/SAC', width: 100, sort: (i) => i.hsn, cell: (i) => (i.hsn ? <span className="mono">{i.hsn}</span> : <span className="warn-text">Missing</span>) },
    { key: 'gst', label: 'GST', width: 70, align: 'right', sort: (i) => i.gstRate, cell: (i) => `${i.gstRate}%` },
    { key: 'sale', label: 'Selling price', width: 130, align: 'right', sort: (i) => i.saleRate, cell: (i) => (i.saleRate ? rateText(i.saleRate) : '') },
    { key: 'buy', label: 'Purchase price', width: 130, align: 'right', sort: (i) => i.purchaseRate, cell: (i) => (i.purchaseRate ? rateText(i.purchaseRate) : '') },
    {
      key: 'qty', label: 'In stock', width: 130, align: 'right', sort: (i) => (i.trackStock ? i.qty : -1e9),
      cell: (i) => (i.trackStock ? <span className={cx(i.qty < 0 ? 'bad-text strong' : isLow(i) && 'warn-text strong')}>{qtyText(i.qty)} {i.unit}</span> : <span className="quiet">{i.kind === 'service' ? 'Service' : 'Not counted'}</span>),
    },
    { key: 'value', label: 'Stock value', width: 140, align: 'right', sort: (i) => i.value, cell: (i) => (i.trackStock ? money(i.value) : ''), foot: money(rows.reduce((n, i) => n + i.value, 0)) },
  ];

  return (
    <Page title="Items and stock" actions={
      <>
        <Button icon={SlidersHorizontal} onClick={() => setEntry({ type: 'stock_adjustment' })}>Correct stock</Button>
        <Button icon={FileSpreadsheet} onClick={() => exportReport('stock-summary', { from: state.prefs.booksFrom, to: state.today }, 'xlsx', state).catch((e) => toast.error(errorText(e)))}>Stock in Excel</Button>
        <Button kind="primary" icon={Plus} hint="Ctrl N" onClick={() => setForm('new')}>New item</Button>
      </>
    }>
      <div className="filters">
        <SearchBox value={query} onChange={setQuery} label="Search items by name, HSN or category" />
        <Segmented label="Show" value={show} onChange={setShow} options={[
          { value: 'all', label: 'All' }, { value: 'low', label: 'Low stock', count: masters.items.filter((i) => i.active && isLow(i)).length },
          { value: 'hidden', label: 'Hidden', count: masters.items.filter((i) => !i.active).length || undefined },
        ]} />
        {tracked.length > 0 && <span className="filter-note">Stock value <b>{inr(value)}</b></span>}
        <button type="button" className="link" onClick={() => void go('/list/stock_adjustment')}>Past corrections</button>
      </div>
      <Card flush>
        <DataTable label="Items" columns={columns} rows={rows} rowKey={(i) => i.id} onOpen={(i) => void go(`/item/${i.id}`)}
          empty={<Empty icon={PackageOpen} title={query || show !== 'all' ? 'Nothing matches' : 'No items yet'} action={!query && show === 'all' && <Button kind="primary" icon={Plus} onClick={() => setForm('new')}>New item</Button>}>
            {show === 'low' ? 'No items are at their reorder level.' : query ? 'Try another search.' : 'Save the UPS models, batteries and services you sell, and invoices fill in by themselves.'}
          </Empty>} />
      </Card>
      {form && <ItemForm item={form === 'new' ? undefined : form} onClose={() => setForm(null)} onSaved={(i) => { setForm(null); void go(`/item/${i.id}`); }} />}
      {entry && <EntryDialog request={entry} onClose={() => setEntry(null)} />}
    </Page>
  );
}

export function ItemPage({ route }: { route: Route }) {
  const { item: find } = useApp();
  const id = Number(route.parts[1]);
  const item = find(id);
  const { run } = useAction();
  const [form, setForm] = useState(false);
  const [entry, setEntry] = useState<EntryRequest | null>(null);
  const moves = useQuery(() => api.masters.itemMoves(id), [id]);
  if (!item) return <Page title="Not found"><Empty title="This item no longer exists" action={<Button onClick={() => void go('/items')}>Show items</Button>} /></Page>;

  const remove = async () => {
    if (!(await ask({ title: `Delete ${item.name}?`, body: 'You can only delete an item that is not on any bill.', confirm: 'Delete', danger: true }))) return;
    await run(async () => { await api.masters.removeItem(id); await go('/items', { replace: true, force: true }); }, `${item.name} deleted`);
  };
  const average = item.qty > 0 ? item.value / item.qty : 0;
  const margin = item.saleRate > 0 && average > 0 ? ((item.saleRate * 100 - average) / (item.saleRate * 100)) * 100 : null;
  const rows = [...(moves.data ?? [])].reverse().map((m, i) => ({ ...m, key: `${m.voucherId}-${i}` }));

  return (
    <Page
      back={<IconButton icon={ArrowLeft} label="Back" onClick={() => void goBack('/items')} />}
      title={<>{item.name}{!item.active && <span className="pill off"><i />Hidden</span>}</>}
      subtitle={[item.kind === 'service' ? 'Service' : 'Goods', item.hsn && `HSN/SAC ${item.hsn}`, `${item.gstRate}% GST`, item.category].filter(Boolean).join('  ·  ')}
      actions={
        <>
          <Button icon={Pencil} onClick={() => setForm(true)}>Edit</Button>
          {item.trackStock && <Button icon={SlidersHorizontal} onClick={() => setEntry({ type: 'stock_adjustment', itemId: id })}>Correct stock</Button>}
          <IconButton icon={Trash2} label="Delete" className="boxed" onClick={() => void remove()} />
        </>
      }
    >
      <div className="stats">
        {item.trackStock && <Stat label="In stock" value={`${qtyText(item.qty)} ${item.unit}`} tone={item.qty < 0 ? 'bad' : item.reorderLevel > 0 && item.qty <= item.reorderLevel ? 'warn' : undefined} sub={item.reorderLevel ? `Reorder at ${qtyText(item.reorderLevel)}` : undefined} />}
        {item.trackStock && <Stat label="Stock value" value={inr(item.value)} sub={average ? `Average cost ${inr(Math.round(average))}` : undefined} />}
        <Stat label="Selling price" value={item.saleRate ? `₹${rateText(item.saleRate)}` : 'Not set'} sub={margin !== null ? `${margin.toFixed(1)}% margin at average cost` : 'Before GST'} />
        <Stat label="Purchase price" value={item.purchaseRate ? `₹${rateText(item.purchaseRate)}` : 'Not set'} sub="Before GST" />
      </div>
      {item.qty < 0 && <Notice tone="warn" action={<Button small onClick={() => setForm(true)}>Enter opening stock</Button>}>More was sold than the purchases entered. Add the missing purchase bills or the opening stock, so your gross profit is right.</Notice>}
      {item.details && <Card title="Printed under the name"><p className="pre">{item.details}</p></Card>}
      {item.trackStock ? (
        <Card flush title="Stock movement">
          {!moves.data ? <Loading /> : (
            <DataTable label="Stock movement" rows={rows} rowKey={(m) => m.key} onOpen={(m) => void go(`/view/${m.voucherId}`)} empty={<Empty title="No movement yet">Purchases and invoices with this item appear here.</Empty>}
              columns={[
                { key: 'date', label: 'Date', width: 110, cell: (m) => formatDate(m.date) },
                { key: 'type', label: 'Type', width: 150, cell: (m) => VOUCHERS[m.type].label },
                { key: 'number', label: 'Number', width: 140, cell: (m) => <span className="mono strong">{m.number}</span> },
                { key: 'name', label: 'Name', cell: (m) => m.partyName },
                { key: 'in', label: 'In', align: 'right', width: 80, cell: (m) => (m.qty > 0 ? qtyText(m.qty) : '') },
                { key: 'out', label: 'Out', align: 'right', width: 80, cell: (m) => (m.qty < 0 ? qtyText(-m.qty) : '') },
                { key: 'cost', label: 'Cost', align: 'right', width: 120, cell: (m) => money(m.cost) },
                { key: 'balance', label: 'Stock', align: 'right', width: 90, className: 'strong', cell: (m) => qtyText(m.balanceQty) },
              ]} />
          )}
        </Card>
      ) : item.kind === 'goods' && <Notice action={<Button small onClick={() => setForm(true)}>Start counting</Button>}>This item is not counted. Switch counting on to see its stock here and make gross profit more accurate.</Notice>}
      {form && <ItemForm item={item} onClose={() => setForm(false)} onSaved={() => setForm(false)} />}
      {entry && <EntryDialog request={entry} onClose={() => setEntry(null)} />}
    </Page>
  );
}

/* ------------------------------ Chart of accounts ------------------------------ */

const ORDER: GroupCode[] = ['current_assets', 'fixed_assets', 'investments', 'capital', 'loans', 'current_liabilities', 'suspense', 'profit_loss', 'sales', 'direct_income', 'indirect_income', 'purchases', 'direct_expenses', 'indirect_expenses'];

export function Ledgers() {
  const { masters } = useApp();
  const { run } = useAction();
  const [query, setQuery] = useState('');
  const [withParties, setWithParties] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [form, setForm] = useState<Ledger | 'new' | null>(null);
  const [shut, setShut] = useState<Set<string>>(new Set());
  useHotkeys({ 'ctrl+n': () => setForm('new') });

  const groups = useMemo(() => {
    const list = masters.ledgers.filter((l) => (withParties || !l.partyId) && (hidden || l.active) && has(query, l.name, GROUPS[l.grp].name));
    return ORDER.map((root) => ({ root, ledgers: list.filter((l) => rootGroup(l.grp) === root).sort((a, b) => a.grp.localeCompare(b.grp) || a.name.localeCompare(b.name)) })).filter((g) => g.ledgers.length);
  }, [masters.ledgers, withParties, hidden, query]);
  const side = (n: Paise) => (n === 0 ? <span className="quiet">0.00</span> : <>{money(Math.abs(n))} <span className="quiet">{n > 0 ? 'Dr' : 'Cr'}</span></>);

  const remove = async (l: Ledger) => {
    if (await ask({ title: `Delete ${l.name}?`, body: 'You can only delete an account that has no entries.', confirm: 'Delete', danger: true })) await run(() => api.masters.removeLedger(l.id), `${l.name} deleted`);
  };

  return (
    <Page title="Chart of accounts" subtitle="The accounts behind your reports. Group names match Tally." actions={
      <><Button onClick={() => void go('/openings')}>Opening balances</Button><Button kind="primary" icon={Plus} hint="Ctrl N" onClick={() => setForm('new')}>New account</Button></>
    }>
      <div className="filters">
        <SearchBox value={query} onChange={setQuery} label="Search accounts" />
        <Check checked={withParties} onChange={setWithParties}>Show customers and suppliers</Check>
        <Check checked={hidden} onChange={setHidden}>Show hidden</Check>
      </div>
      {groups.map(({ root, ledgers }) => {
        const closed = shut.has(root) && !query;
        return (
          <Card key={root} flush className="account-group">
            <button type="button" className="group-head" aria-expanded={!closed} onClick={() => setShut((s) => { const n = new Set(s); if (!n.delete(root)) n.add(root); return n; })}>
              <ChevronDown size={16} className={cx(closed && 'turn')} /><b>{GROUPS[root].name}</b><span className="quiet">{ledgers.length}</span><span className="push">{side(ledgers.reduce((n, l) => n + l.balance, 0))}</span>
            </button>
            {!closed && (
              <table className="table">
                <tbody>
                  {ledgers.map((l) => (
                    <tr key={l.id} className={cx('open', !l.active && 'dim')} tabIndex={0}
                      onClick={(e) => { if (!(e.target as HTMLElement).closest('button')) void go(to('/report/ledger', { ledgerId: l.id })); }}
                      onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) void go(to('/report/ledger', { ledgerId: l.id })); }}>
                      <td>{l.name}{l.grp !== root && <span className="quiet"> {GROUPS[l.grp].name}</span>}</td>
                      <td className="r" style={{ width: 190 }}>{side(l.balance)}</td>
                      <td className="row-actions">
                        {l.partyId
                          ? <IconButton icon={Pencil} size={15} label={`Open ${l.name}`} onClick={() => void go(`/party/${l.partyId}`)} />
                          : <><IconButton icon={Pencil} size={15} label={`Edit ${l.name}`} onClick={() => setForm(l)} />{!l.code && <IconButton icon={Trash2} size={15} label={`Delete ${l.name}`} onClick={() => void remove(l)} />}</>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        );
      })}
      {!groups.length && <Empty title="Nothing matches">Try another search.</Empty>}
      {form && <LedgerForm ledger={form === 'new' ? undefined : form} onClose={() => setForm(null)} onSaved={() => setForm(null)} />}
    </Page>
  );
}

/** One page to type every opening balance, with a running check that both sides agree. */
export function Openings() {
  const { masters, state } = useApp();
  const { run, busy } = useAction();
  const [edits, setEdits] = useState<Map<number, Paise>>(new Map());
  const [query, setQuery] = useState('');
  useDirty(edits.size > 0);

  const rows = masters.ledgers.filter((l) => GROUPS[l.grp].statement === 'bs' && l.grp !== 'profit_loss' && l.active);
  const value = (l: Ledger): Paise => edits.get(l.id) ?? l.opening;
  const stock = masters.items.filter((i) => i.trackStock).reduce((n, i) => n + Math.round(i.openingQty * i.openingRate * 100), 0);
  const others = masters.ledgers.filter((l) => !rows.includes(l)).reduce((n, l) => n + l.opening, 0);
  const difference = rows.reduce((n, l) => n + value(l), 0) + others + (state.prefs.stockMode === 'auto' ? stock : 0);
  const groups = ORDER.map((root) => ({ root, list: rows.filter((l) => rootGroup(l.grp) === root && has(query, l.name, GROUPS[l.grp].name)) })).filter((g) => g.list.length);

  const set = (l: Ledger, v: Paise) => setEdits((m) => { const n = new Map(m); if (v === l.opening) n.delete(l.id); else n.set(l.id, v); return n; });
  const save = () => run(async () => {
    await api.masters.saveOpenings([...edits].map(([id, opening]) => ({ id, opening })));
    setEdits(new Map());
  }, 'Opening balances saved');
  useHotkeys({ 'ctrl+s': () => { if (edits.size) void save(); } });

  return (
    <Page title="Opening balances" subtitle={`What each account held at the start of ${formatDate(state.prefs.booksFrom)}. Your auditor's last balance sheet has these figures.`}
      back={<IconButton icon={ArrowLeft} label="Back" onClick={() => void goBack('/accounts')} />}
      actions={<Button kind="primary" busy={busy} disabled={!edits.size} hint="Ctrl S" onClick={() => void save()}>Save</Button>}>
      <div className="filters"><SearchBox value={query} onChange={setQuery} label="Search accounts, customers and suppliers" /></div>
      <Notice tone={difference === 0 ? 'good' : 'info'}>
        {difference === 0 ? 'The opening balances agree.'
          : <>The two sides differ by <b>{inr(Math.abs(difference))}</b>. If everything else is entered, the owner's capital is {difference > 0 ? 'short by' : 'too high by'} this amount. It usually goes to Capital Account on the Credit side.</>}
        {' '}{state.prefs.stockMode === 'auto' && <>Opening stock of {inr(stock)} comes from your items.</>}
      </Notice>
      <div onKeyDown={enterMovesOn}>
        {groups.map(({ root, list }) => (
          <Card key={root} flush title={GROUPS[root].name}>
            <table className="table compact">
              <tbody>
                {list.map((l) => {
                  const v = value(l);
                  const natural = GROUPS[l.grp].nature === 'asset' ? 1 : -1;
                  const sign = v === 0 ? natural : v > 0 ? 1 : -1;
                  return <OpeningRow key={l.id} ledger={l} value={v} sign={sign} changed={edits.has(l.id)} onChange={(x) => set(l, x)} />;
                })}
              </tbody>
            </table>
          </Card>
        ))}
      </div>
    </Page>
  );
}

function OpeningRow({ ledger: l, value, sign, changed, onChange }: { ledger: Ledger; value: Paise; sign: 1 | -1; changed: boolean; onChange: (v: Paise) => void }) {
  // Remembers the chosen side while the amount is still zero.
  const [side, setSide] = useState<1 | -1>(sign);
  return (
    <tr className={cx(changed && 'on')}>
      <td>{l.name} <span className="quiet">{GROUPS[l.grp].name}</span></td>
      <td style={{ width: 190 }}><MoneyInput aria-label={`Opening balance of ${l.name}`} value={Math.abs(value)} onChange={(x) => onChange(side * x || 0)} /></td>
      <td style={{ width: 150 }}>
        <Select aria-label={`Side of ${l.name}`} value={side === 1 ? 'dr' : 'cr'} onChange={(x) => { const s = x === 'dr' ? 1 : -1; setSide(s); onChange(s * Math.abs(value) || 0); }}
          options={l.partyId ? [{ value: 'dr', label: 'They owe us' }, { value: 'cr', label: 'We owe them' }] : [{ value: 'dr', label: 'Debit' }, { value: 'cr', label: 'Credit' }]} />
      </td>
    </tr>
  );
}
