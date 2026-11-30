import {
  ArrowDownLeft, ArrowLeftRight, ArrowUpRight, BarChart3, BookOpen, Boxes, ChevronDown, ClipboardList, FileCheck2, FileMinus2, FileText, FileUp, Landmark, LayoutDashboard, LayoutTemplate,
  NotebookPen, PackageCheck, Plus, Receipt, ReceiptText, Search, Settings as Cog, ShoppingCart, Truck, Undo2, UserRound, Users, Warehouse, Zap, type LucideIcon,
} from 'lucide-react';
import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatDate } from '@shared/dates';
import { inr } from '@shared/money';
import { REPORTS } from '@shared/reports';
import type { VoucherSummary, VoucherType } from '@shared/types';
import { VOUCHER_TYPES, VOUCHERS } from '@shared/vouchers';
import { api } from './lib/api';
import { go, useRoute, type Route } from './lib/router';
import { AppProvider, useAction, useApp, useHotkeys, useRemembered } from './lib/state';
import { AuditorPack } from './screens/Auditor';
import { Dashboard } from './screens/Dashboard';
import { DocEditorScreen } from './screens/DocEditor';
import { DocList } from './screens/DocList';
import { Funds, Reconcile } from './screens/Funds';
import { ItemPage, Items, Ledgers, Openings, Parties, PartyPage } from './screens/Masters';
import { EntryDialog, type EntryRequest } from './screens/Money';
import { ReportPage, Reports } from './screens/Reports';
import { Settings } from './screens/Settings';
import { Templates } from './screens/Templates';
import { VoucherView } from './screens/VoucherView';
import { Welcome } from './screens/Welcome';
import { Questions, Toasts } from './ui/dialogs';
import { Button, cx, Empty, Loading, Menu, Page, Select } from './ui/kit';

/* ------------------------------ Screens ------------------------------ */

function Screen({ route }: { route: Route }) {
  const { state } = useApp();
  switch (route.parts[0]) {
    case undefined: return <Dashboard />;
    case 'list': return <DocList route={route} />;
    case 'new': return VOUCHERS[route.parts[1] as VoucherType]?.hasLines ? <DocEditorScreen route={route} /> : <Missing />;
    case 'edit': return <DocEditorScreen route={route} />;
    case 'view': return <VoucherView route={route} />;
    case 'customers': case 'suppliers': return <Parties key={route.parts[0]} route={route} />;
    case 'party': return <PartyPage key={route.parts[1]} route={route} />;
    case 'items': return <Items key={route.key} route={route} />;
    case 'item': return <ItemPage key={route.parts[1]} route={route} />;
    case 'accounts': return <Ledgers />;
    case 'openings': return <Openings />;
    case 'funds': return <Funds />;
    case 'reconcile': return <Reconcile key={route.parts[1]} route={route} />;
    case 'reports': return <Reports />;
    case 'report': return <ReportPage route={route} />;
    case 'auditor': return <AuditorPack />;
    case 'templates': return <Templates key={state.companyId} />;
    case 'settings': return <Settings route={route} />;
    default: return <Missing />;
  }
}
const Missing = () => <Page title="Not found"><Empty title="This page does not exist" action={<Button onClick={() => void go('/')}>Go to the dashboard</Button>} /></Page>;

/** If a screen fails, the rest of the app keeps working. Saved data is never affected. */
class Guard extends Component<{ children: ReactNode; resetKey: string }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidUpdate(previous: { resetKey: string }) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.setState({ error: null });
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <Page title="This page could not be shown">
        <Empty title="Something went wrong on this page" action={<Button kind="primary" onClick={() => this.setState({ error: null })}>Try again</Button>}>
          Your saved entries are safe. Details: {this.state.error.message}
        </Empty>
      </Page>
    );
  }
}

/* ------------------------------ Sidebar ------------------------------ */

interface NavItem { label: string; path: string; icon: LucideIcon; types?: VoucherType[]; also?: string[]; hint?: string }
const list = (type: VoucherType, icon: LucideIcon, label = VOUCHERS[type].plural): NavItem => ({ label, path: `/list/${type}`, icon, types: [type], hint: VOUCHERS[type].shortcut });

const NAV: { id: string; title?: string; items: NavItem[]; more?: NavItem[] }[] = [
  { id: 'home', items: [{ label: 'Dashboard', path: '/', icon: LayoutDashboard }] },
  {
    id: 'sales', title: 'Sales', items: [list('invoice', ReceiptText), list('quotation', FileText), { label: 'Customers', path: '/customers', icon: Users }],
    more: [list('proforma', FileCheck2), list('challan', Truck), list('credit_note', FileMinus2)],
  },
  {
    id: 'purchases', title: 'Purchases', items: [list('purchase', ShoppingCart), { label: 'Suppliers', path: '/suppliers', icon: Warehouse }],
    more: [list('purchase_order', ClipboardList), list('debit_note', Undo2)],
  },
  {
    id: 'money', title: 'Money', items: [
      { label: 'Cash and bank', path: '/funds', icon: Landmark, also: ['reconcile'] }, list('receipt', ArrowDownLeft, 'Money received'), list('payment', ArrowUpRight, 'Money paid'), list('expense', Receipt),
    ],
    more: [list('contra', ArrowLeftRight)],
  },
  {
    id: 'accounts', title: 'Accounts', items: [
      { label: 'Items and stock', path: '/items', icon: Boxes, also: ['item'], types: ['stock_adjustment'] }, { label: 'Reports', path: '/reports', icon: BarChart3, also: ['report'] }, { label: 'Auditor pack', path: '/auditor', icon: PackageCheck },
    ],
    more: [list('journal', NotebookPen), { label: 'Chart of accounts', path: '/accounts', icon: BookOpen, also: ['openings'] }],
  },
  { id: 'setup', items: [{ label: 'Invoice templates', path: '/templates', icon: LayoutTemplate }, { label: 'Settings', path: '/settings', icon: Cog }] },
];

function Sidebar({ route }: { route: Route }) {
  const { state, party } = useApp();
  const { run } = useAction();
  const [open, setOpen] = useRemembered<string[]>('nav.more', []);
  const [viewed, setViewed] = useState<VoucherType | null>(null);
  const [first, second] = route.parts;

  // While an entry is open, highlight the list it belongs to.
  useEffect(() => {
    if (first !== 'view' && first !== 'edit') { setViewed(null); return; }
    let live = true;
    api.vouchers.get(Number(second)).then((v) => { if (live) setViewed(v.type); }, () => undefined);
    return () => { live = false; };
  }, [first, second]);

  const type = first === 'list' || first === 'new' ? (second as VoucherType) : viewed;
  const isOn = (i: NavItem): boolean => {
    if (type) return !!i.types?.includes(type);
    if (first === 'party') return i.path === (party(Number(second))?.kind === 'supplier' ? '/suppliers' : '/customers');
    const root = i.path.split('/')[1];
    return (root || undefined) === first || !!(first && i.also?.includes(first));
  };
  const link = (i: NavItem) => (
    <button key={i.path} type="button" className="nav-item" aria-current={isOn(i) ? 'page' : undefined} onClick={() => void go(i.path)}>
      <i.icon size={16} /><span>{i.label}</span>{i.hint && <kbd>{i.hint}</kbd>}
    </button>
  );

  return (
    <nav className="sidebar" aria-label="Main">
      <div className="nav-scroll">
        {NAV.map((g) => {
          const expanded = open.includes(g.id) || !!g.more?.some(isOn);
          return (
            <div key={g.id} className="nav-group">
              {g.title && <div className="nav-title">{g.title}</div>}
              {g.items.map(link)}
              {g.more && expanded && g.more.map(link)}
              {g.more && <button type="button" className="nav-more" aria-expanded={expanded} onClick={() => setOpen(open.includes(g.id) ? open.filter((x) => x !== g.id) : [...open, g.id])}><ChevronDown size={13} className={cx(expanded && 'flip')} />{expanded ? 'Less' : 'More'}</button>}
            </div>
          );
        })}
      </div>
      <Menu align="left" label="Company" items={[
        ...state.companies.filter((c) => !c.current).map((c) => ({ label: c.name, icon: Landmark, run: () => void run(() => api.companies.open(c.id), `Opened ${c.name}`).then((ok) => { if (ok) void go('/'); }) })),
        { label: 'Company details', icon: UserRound, line: state.companies.length > 1, run: () => void go('/settings/company') },
        { label: 'All companies', icon: Plus, run: () => void go('/settings/companies') },
      ]}>
        {(p) => <button {...p} type="button" className="company-button"><span className="company-badge">{state.prefix.slice(0, 3)}</span><span className="company-name">{state.company.name}</span><ChevronDown size={14} /></button>}
      </Menu>
    </nav>
  );
}

/* ------------------------------ Search everything ------------------------------ */

interface Hit { key: string; group: string; label: string; sub?: string; icon: LucideIcon; run: () => void }

function Palette({ onClose, onEntry }: { onClose: () => void; onEntry: (r: EntryRequest) => void }) {
  const { masters } = useApp();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  // Results are kept with the words they were found for, so Enter can never open an old one.
  const [result, setResult] = useState<{ q: string; list: VoucherSummary[] }>({ q: '', list: [] });
  const listBox = useRef<HTMLDivElement>(null);
  const q = query.trim().toLowerCase();
  const found = useMemo(() => (result.q === q ? result.list : []), [result, q]);

  useEffect(() => {
    if (q.length < 2) return;
    let live = true;
    const timer = setTimeout(() => {
      api.vouchers.list({ types: VOUCHER_TYPES, search: q, limit: 7 }).then((r) => { if (live) setResult({ q, list: r }); }, () => undefined);
    }, 120);
    return () => { live = false; clearTimeout(timer); };
  }, [q]);

  const hits = useMemo<Hit[]>(() => {
    const words = q.split(/\s+/).filter(Boolean);
    const match = (...texts: string[]) => words.every((w) => texts.join(' ').toLowerCase().includes(w));
    const create = VOUCHER_TYPES.map((t): Hit => ({
      key: `new-${t}`, group: 'Create', label: `New ${VOUCHERS[t].label.toLowerCase()}`, sub: VOUCHERS[t].shortcut, icon: Plus,
      run: () => { if (VOUCHERS[t].hasLines && t !== 'expense' && t !== 'stock_adjustment') void go(`/new/${t}`); else onEntry({ type: t }); },
    }));
    const pages = NAV.flatMap((g) => [...g.items, ...(g.more ?? [])]).map((i): Hit => ({ key: `go-${i.path}`, group: 'Go to', label: i.label, icon: i.icon, run: () => void go(i.path) }));
    if (!q) return [...create.slice(0, 2), ...create.filter((c) => ['new-purchase', 'new-receipt', 'new-payment', 'new-expense'].includes(c.key)), ...pages.slice(0, 6)];
    return [
      ...create.filter((h) => match(h.label)).slice(0, 4),
      ...found.map((v): Hit => ({ key: `v-${v.id}`, group: 'Entries', label: `${VOUCHERS[v.type].label} ${v.number}`, sub: `${v.about}  ·  ${formatDate(v.date)}  ·  ${inr(v.total)}`, icon: ReceiptText, run: () => void go(`/view/${v.id}`) })),
      ...masters.parties.filter((p) => match(p.name, p.phone, p.gstin, p.city)).slice(0, 6).map((p): Hit => ({ key: `p-${p.id}`, group: 'Customers and suppliers', label: p.name, sub: [p.city, p.phone].filter(Boolean).join('  ·  '), icon: UserRound, run: () => void go(`/party/${p.id}`) })),
      ...masters.items.filter((i) => match(i.name, i.hsn, i.category)).slice(0, 5).map((i): Hit => ({ key: `i-${i.id}`, group: 'Items', label: i.name, sub: i.hsn, icon: Boxes, run: () => void go(`/item/${i.id}`) })),
      ...REPORTS.filter((r) => match(r.title, r.about)).slice(0, 5).map((r): Hit => ({ key: `r-${r.id}`, group: 'Reports', label: r.title, sub: r.about, icon: BarChart3, run: () => void go(`/report/${r.id}`) })),
      ...pages.filter((h) => match(h.label)).slice(0, 5),
    ];
  }, [q, found, masters, onEntry]);
  useEffect(() => setActive(0), [q]);
  useEffect(() => { listBox.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); }, [active]);

  const choose = (h?: Hit) => { if (h) { onClose(); h.run(); } };
  let group = '';
  return (
    <div className="backdrop top" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search" data-dialog>
        <div className="palette-input"><Search size={18} aria-hidden />
          <input autoFocus value={query} placeholder="Search invoices, customers, items, reports..." aria-label="Search" onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); onClose(); }
              else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(hits.length - 1, a + 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
              else if (e.key === 'Enter') { e.preventDefault(); choose(hits[active]); }
              else if (e.key === 'Tab') e.preventDefault();
            }} />
        </div>
        <div className="palette-list" role="listbox" ref={listBox}>
          {hits.map((h, i) => {
            const head = h.group !== group ? (group = h.group) : null;
            return (
              <div key={h.key} role="presentation">
                {head && <div className="combo-group">{head}</div>}
                <div role="option" aria-selected={i === active} className="palette-hit" onMouseMove={() => setActive(i)} onClick={() => choose(h)}><h.icon size={16} /><span><b>{h.label}</b>{h.sub && <small>{h.sub}</small>}</span></div>
              </div>
            );
          })}
          {!hits.length && <div className="combo-none">Nothing found for "{query}"</div>}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------ Frame ------------------------------ */

function Frame() {
  const { state, fy, setFy } = useApp();
  const { run } = useAction();
  const route = useRoute();
  const [entry, setEntry] = useState<EntryRequest | null>(null);
  const [palette, setPalette] = useState(false);

  useHotkeys({
    f8: () => void go('/new/invoice'), f9: () => void go('/new/purchase'),
    f6: () => setEntry({ type: 'receipt' }), f5: () => setEntry({ type: 'payment' }), f4: () => setEntry({ type: 'contra' }), f7: () => setEntry({ type: 'journal' }),
    'ctrl+k': () => setPalette(true),
  });
  const create = (type: VoucherType, icon: LucideIcon) => ({
    label: VOUCHERS[type].label, icon, hint: VOUCHERS[type].shortcut,
    run: () => { if (VOUCHERS[type].hasLines && type !== 'expense') void go(`/new/${type}`); else setEntry({ type }); },
  });
  const real = state.companies.find((c) => !c.demo);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand-mark"><span className="bolt"><Zap size={16} fill="currentColor" /></span><span><b>Static Power System</b><small>Billing Software</small></span></div>
        <button type="button" className="search-button" onClick={() => setPalette(true)}><Search size={15} /><span>Search invoices, customers, reports...</span><kbd>Ctrl K</kbd></button>
        <div className="topbar-right">
          <Menu label="Create" items={[
            create('invoice', ReceiptText), create('quotation', FileText), create('purchase', ShoppingCart), { ...create('receipt', ArrowDownLeft), label: 'Money received', line: true },
            { ...create('payment', ArrowUpRight), label: 'Money paid' }, create('expense', Receipt), create('contra', ArrowLeftRight), create('journal', NotebookPen),
            { label: 'Import from Excel', icon: FileUp, line: true, run: () => void go('/settings/import') },
          ]}>{(p) => <Button {...p} small className="new-button" icon={Plus}>New</Button>}</Menu>
          <Select className="year" aria-label="Financial year" value={fy} onChange={setFy} options={state.years.map((y) => ({ value: y, label: `FY ${y}` }))} />
        </div>
      </header>
      <Sidebar route={route} />
      <main className="main">
        {state.demo && (
          <div className="demo-bar"><span><b>Demo company.</b> Everything here is made up, so try anything you like.</span>
            {real ? <Button small onClick={() => void run(() => api.companies.open(real.id), `Opened ${real.name}`).then((ok) => { if (ok) void go('/'); })}>Back to {real.name}</Button>
              : <Button small onClick={() => void go('/settings/companies')}>Set up my company</Button>}</div>
        )}
        <Guard resetKey={`${route.key}|${state.companyId}`}><div className="screen" key={state.companyId}><Screen route={route} /></div></Guard>
      </main>
      {entry && <EntryDialog key={JSON.stringify(entry)} request={entry} onClose={() => setEntry(null)} />}
      {palette && <Palette onClose={() => setPalette(false)} onEntry={setEntry} />}
    </div>
  );
}

export function App() {
  return (
    <>
      <AppProvider welcome={(done) => <Welcome onDone={done} />} fallback={(error) => (
        <div className="boot">
          <span className="bolt big"><Zap size={30} fill="currentColor" /></span>
          {error ? <Empty title="The software could not start">{error}</Empty> : <Loading />}
        </div>
      )}>
        <Frame />
      </AppProvider>
      <Questions />
      <Toasts />
    </>
  );
}
