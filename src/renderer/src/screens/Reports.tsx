import { ArrowLeft, ChevronDown, FileSpreadsheet, FileText, FolderInput, Printer, Sheet } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { GROUPS } from '@shared/accounts';
import { fyRange, isISODate, monthInfo, monthOf } from '@shared/dates';
import { inr, money } from '@shared/money';
import { cellText, isNumeric } from '@shared/print';
import { REPORT_BY_ID, REPORT_GROUPS, REPORTS, type ReportInfo } from '@shared/reports';
import type { ReportParams, ReportSection, RowLink } from '@shared/types';
import { api, errorText } from '../lib/api';
import { exportReport } from '../lib/exports';
import { go, goBack, to, type Route } from '../lib/router';
import { useAction, useApp, useHotkeys, useQuery } from '../lib/state';
import { Combo } from '../ui/combo';
import { ask, toast } from '../ui/dialogs';
import { Button, Card, cx, Empty, IconButton, Loading, makePeriod, Menu, Notice, Page, PeriodPicker, Stat, type Period } from '../ui/kit';

export function Reports() {
  return (
    <Page title="Reports" subtitle="Open any report, then click a line to see what is behind it. Each one saves as Excel, PDF or CSV.">
      <div className="report-groups">
        {REPORT_GROUPS.map((g) => (
          <Card key={g} title={g}>
            <ul className="report-list">
              {REPORTS.filter((r) => r.group === g).map((r) => <li key={r.id}><button type="button" onClick={() => void go(`/report/${r.id}`)}><b>{r.title}</b><small>{r.about}</small></button></li>)}
            </ul>
          </Card>
        ))}
      </div>
    </Page>
  );
}

const follow = (link: RowLink, params: ReportParams): void => {
  if (link.voucherId) void go(`/view/${link.voucherId}`);
  else if (link.partyId) void go(`/party/${link.partyId}`);
  else if (link.itemId) void go(`/item/${link.itemId}`);
  else if (link.ledgerId) void go(to('/report/ledger', { ledgerId: link.ledgerId, from: params.from, to: params.to }));
  else if (link.report) void go(to(`/report/${link.report}`, { from: params.from, to: params.to }));
};

export function ReportPage({ route }: { route: Route }) {
  const info = REPORT_BY_ID.get(route.parts[1]);
  return info ? <ReportView key={info.id} info={info} route={route} /> : <Page title="Not found"><Empty title="This report does not exist" action={<Button onClick={() => void go('/reports')}>Show all reports</Button>} /></Page>;
}

function ReportView({ info, route }: { info: ReportInfo; route: Route }) {
  const { state, masters, fy, party, ledger } = useApp();
  const q = route.query;
  const number = (key: string) => Number(q.get(key)) || undefined;
  const start = (): Period => {
    const from = q.get('from');
    const end = q.get('to');
    if (isISODate(from) && isISODate(end)) return { preset: 'custom', from, to: end };
    if (fy !== state.fy) return { preset: 'custom', ...fyRange(fy) };
    if (info.group === 'GST and TDS') return makePeriod('this_month');
    if (info.id === 'day-book') return makePeriod('this_month');
    const year = makePeriod('this_fy');
    // Balances are shown as they stand today.
    return info.asOf ? { preset: 'custom', from: year.from, to: state.today } : year;
  };
  const [period, setPeriod] = useState<Period>(start);
  const [ledgerId, setLedgerId] = useState<number | undefined>(number('ledgerId'));
  const [partyId, setPartyId] = useState<number | undefined>(number('partyId'));
  const [itemId, setItemId] = useState<number | undefined>(number('itemId'));
  const [tab, setTab] = useState(0);
  const [working, setWorking] = useState('');

  // Opening the same report for another account or period updates this page.
  useEffect(() => {
    setLedgerId(number('ledgerId'));
    setPartyId(number('partyId'));
    if (q.get('from')) setPeriod(start());
    setTab(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.key]);

  const params: ReportParams = { from: period.from, to: period.to, ledgerId, partyId, itemId };
  const ready = (info.needs !== 'ledger' || !!ledgerId) && (info.needs !== 'party' || !!partyId);
  const { data: report, error, loading } = useQuery(async () => (ready ? api.reports.run(info.id, params) : null), [info.id, period.from, period.to, ledgerId, partyId, itemId]);
  const section = report?.sections[Math.min(tab, report.sections.length - 1)];

  const work = async (name: string, job: () => Promise<unknown>) => {
    if (working || !ready) return;
    setWorking(name);
    try { await job(); } catch (e) { toast.error(errorText(e)); } finally { setWorking(''); }
  };
  const save = (format: 'xlsx' | 'pdf' | 'csv', choose = false) => work(format, () => exportReport(info.id, params, format, state, choose));
  const print = () => work('print', () => api.reports.print(info.id, params));
  useHotkeys({ 'ctrl+p': () => void print() });

  const ledgers = useMemo(() => masters.ledgers.map((l) => ({ id: l.id, label: l.name, sub: GROUPS[l.grp].name, right: l.balance ? `${money(Math.abs(l.balance))} ${l.balance > 0 ? 'Dr' : 'Cr'}` : undefined })), [masters.ledgers]);
  const parties = useMemo(() => masters.parties.map((p) => ({ id: p.id, label: p.name, sub: p.city, words: `${p.phone} ${p.gstin}` })), [masters.parties]);
  const items = useMemo(() => masters.items.filter((i) => i.trackStock).map((i) => ({ id: i.id, label: i.name })), [masters.items]);
  const subject = info.id === 'ledger' ? ledger(ledgerId)?.name : info.id === 'statement' ? party(partyId)?.name : undefined;

  return (
    <Page
      back={<IconButton icon={ArrowLeft} label="Back" onClick={() => void goBack('/reports')} />}
      title={subject ? `${info.title}: ${subject}` : info.title} subtitle={report?.period ?? info.about}
      actions={
        <>
          <Button icon={Printer} busy={working === 'print'} disabled={!ready} onClick={print}>Print</Button>
          <Button icon={FileText} busy={working === 'pdf'} disabled={!ready} onClick={() => save('pdf')}>PDF</Button>
          <Button kind="primary" icon={FileSpreadsheet} busy={working === 'xlsx'} disabled={!ready} onClick={() => save('xlsx')}>Excel</Button>
          <Menu label="More ways to save" items={[
            { label: 'Save as CSV', icon: Sheet, run: () => void save('csv') },
            { label: 'Save Excel as...', icon: FolderInput, run: () => void save('xlsx', true) },
            { label: 'Save PDF as...', icon: FolderInput, run: () => void save('pdf', true) },
          ]}>{(p) => <IconButton {...p} icon={ChevronDown} label="More ways to save" className="boxed" disabled={!ready} />}</Menu>
        </>
      }
    >
      <div className="filters">
        {info.needs === 'ledger' && <Combo className="filter-combo" value={ledgerId ?? null} options={ledgers} placeholder="Choose an account" autoFocus={!ledgerId} aria-label="Account" onPick={(o) => setLedgerId(o.id)} />}
        {info.needs === 'party' && <Combo className="filter-combo" value={partyId ?? null} options={parties} placeholder="Choose a customer or supplier" autoFocus={!partyId} aria-label="Customer or supplier" onPick={(o) => setPartyId(o.id)} />}
        {info.filter === 'item' && <Combo className="filter-combo" value={itemId ?? null} options={items} placeholder="All items" aria-label="Item" onPick={(o) => setItemId(o.id)} onClear={() => setItemId(undefined)} />}
        {!info.yearly && <PeriodPicker value={period} onChange={setPeriod} asOf={info.asOf} />}
        {info.yearly && <span className="filter-note">Change the year in the top bar</span>}
      </div>
      <YearSync yearly={!!info.yearly} onYear={(y) => setPeriod({ preset: 'custom', ...fyRange(y) })} />

      {info.id === 'gstr3b' && state.company.gstin && <GstEntry date={period.to} />}
      {error && <Notice tone="bad">{error}</Notice>}
      {!ready ? <Empty title={info.needs === 'ledger' ? 'Choose an account above' : 'Choose a customer or supplier above'} />
        : !report || !section ? (!error && <Loading />) : (
          <div className={cx(loading && 'refreshing')}>
            {report.sections.length > 1 && (
              <div className="tabs" role="tablist">
                {report.sections.map((s, i) => {
                  const rows = s.rows.filter((r) => r.kind !== 'total').length;
                  return <button key={s.id} type="button" role="tab" aria-selected={s === section} onClick={() => setTab(i)}>{s.title}{info.id === 'gstr1' && <span className="count">{rows}</span>}</button>;
                })}
              </div>
            )}
            <Section section={section} params={params} />
          </div>
        )}
    </Page>
  );
}

/** Reports for a whole year follow the year chosen in the top bar. */
function YearSync({ yearly, onYear }: { yearly: boolean; onYear: (fy: string) => void }) {
  const { fy } = useApp();
  useEffect(() => { if (yearly) onYear(fy); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [fy, yearly]);
  return null;
}

const PAGE = 400;

function Section({ section: s, params }: { section: ReportSection; params: ReportParams }) {
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [s.id]);
  const totals = s.rows.filter((r) => r.kind === 'total');
  const long = s.rows.length > limit;
  // Keep the closing total in view even when a long list is cut short.
  const rows = long ? [...s.rows.slice(0, limit), ...totals.slice(-1).filter((t) => s.rows.indexOf(t) >= limit)] : s.rows;
  return (
    <>
      {s.figures && s.figures.length > 0 && <div className="stats">{s.figures.map((f) => <Stat key={f.label} label={f.label} value={f.plain ?? inr(f.value)} tone={!f.plain && f.value < 0 ? 'bad' : undefined} />)}</div>}
      <Card flush>
        {s.rows.length === 0 ? <Empty title="Nothing to show for this period">Try a different date range.</Empty> : (
          <div className="table-wrap report-table">
            <table className="table compact" aria-label={s.title}>
              <thead><tr>{s.columns.map((c) => <th key={c.key} className={cx(isNumeric(c.type) && 'r')} style={{ minWidth: Math.round((c.width ?? 14) * (isNumeric(c.type) ? 6.6 : 5.6)) }}>{c.label}</th>)}</tr></thead>
              <tbody>
                {rows.map((r, i) => {
                  const open = r.link ? () => follow(r.link!, params) : undefined;
                  return (
                    <tr key={i} className={cx(r.kind && r.kind !== 'row' && `k-${r.kind}`, open && 'open')} tabIndex={open ? 0 : undefined}
                      onClick={open && ((e) => { if (!(e.target as HTMLElement).closest('button') && !window.getSelection()?.toString()) open(); })}
                      onKeyDown={open && ((e) => { if (e.key === 'Enter' && e.target === e.currentTarget) open(); })}>
                      {s.columns.map((c, k) => {
                        const text = cellText(r.cells[c.key], c.type);
                        const link = r.links?.[c.key];
                        const value = r.cells[c.key];
                        const negative = (c.type === 'money' || c.type === 'qty') && typeof value === 'number' && value < 0;
                        return (
                          <td key={c.key} className={cx(isNumeric(c.type) && 'r', r.strong?.includes(c.key) && 'strong', negative && 'bad-text', c.type === 'date' || c.type === 'gstdate' ? 'nowrap' : !isNumeric(c.type) && 'pre')} style={k === 0 && r.indent ? { paddingLeft: 12 + r.indent * 18 } : undefined}>
                            {link ? <button type="button" className="link" onClick={() => follow(link, params)}>{text}</button> : text}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {long && <div className="more"><span>Showing {limit.toLocaleString('en-IN')} of {s.rows.length.toLocaleString('en-IN')} lines. Excel and PDF include them all.</span><Button small onClick={() => setLimit(limit + 2000)}>Show more</Button></div>}
      </Card>
      {s.notes && s.notes.length > 0 && <ul className="notes">{s.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
    </>
  );
}

/** Posts the month-end GST journal from the GSTR-3B page. */
function GstEntry({ date }: { date: string }) {
  const { run, busy } = useAction();
  const month = monthInfo(monthOf(date));
  const { data: p } = useQuery(() => api.gst.entryPreview(month.to), [month.to]);
  if (!p) return null;
  if (p.existing) {
    return <Notice tone="good" action={<Button small onClick={() => void go(`/view/${p.existing!.id}`)}>Open {p.existing.number}</Button>}>The GST entry for {p.month} is posted. Pay it from Money out, using the account "GST Payable (net)".</Notice>;
  }
  if (p.entries.length < 2) return null;
  const post = async () => {
    const ok = await ask({
      title: `Post the GST entry for ${p.month}?`, confirm: 'Post the entry',
      body: (
        <>
          <p>This journal, dated {month.to.split('-').reverse().join('-')}, sets your input credit against output tax and moves the rest to GST Payable. Post it once all of the month's bills are entered.</p>
          <table className="table compact"><tbody>{p.lines.map((l) => <tr key={l.name}><td>{l.name}</td><td className="r">{inr(l.debit || l.credit)} {l.debit ? 'Dr' : 'Cr'}</td></tr>)}</tbody></table>
          <p>To pay: <b>{inr(p.toPay)}</b>{p.creditLeft > 0 && <>. Credit carried forward: <b>{inr(p.creditLeft)}</b></>}</p>
        </>
      ),
    });
    if (ok) await run(() => api.gst.postEntry(month.to), (v) => `GST entry ${v.number} posted`);
  };
  return <Notice action={<Button small busy={busy} onClick={() => void post()}>Review and post</Button>}>Month-end GST entry for {p.month}: {p.toPay ? <>pay <b>{inr(p.toPay)}</b></> : <>nothing to pay</>}{p.creditLeft > 0 && <>, with {inr(p.creditLeft)} credit carried forward</>}. This is optional and keeps your GST accounts tidy.</Notice>;
}
