import { CheckCircle2, FolderOpen, Mail, PackageCheck, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { inr, inr0 } from '@shared/money';
import { api, errorText } from '../lib/api';
import { go, to } from '../lib/router';
import { useApp, useQuery, useRemembered } from '../lib/state';
import { toast } from '../ui/dialogs';
import { Button, Card, Check, Loading, makePeriod, Notice, Page, PeriodPicker, Stat, type Period } from '../ui/kit';

type Result = Awaited<ReturnType<typeof api.auditor.create>> & { period: string };

export function AuditorPack() {
  const { state } = useApp();
  const [period, setPeriod] = useState<Period>(() => makePeriod('last_month'));
  const [documents, setDocuments] = useRemembered('pack.documents', true);
  const [bills, setBills] = useRemembered('pack.bills', true);
  const [tally, setTally] = useRemembered('pack.tally', true);
  const [progress, setProgress] = useState<{ done: number; total: number; label: string } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const { data: p, error } = useQuery(() => api.auditor.preview(period.from, period.to), [period.from, period.to]);
  useEffect(() => setResult(null), [period.from, period.to]);
  // The result appears below the fold, so bring it into view.
  const done = useRef<HTMLDivElement>(null);
  useEffect(() => { if (result) done.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [result]);
  useEffect(() => window.sps.onProgress((x) => setProgress((now) => (now ? x : now))), []);

  const create = async () => {
    if (progress || !p) return;
    setResult(null);
    setProgress({ done: 0, total: 1, label: 'Starting' });
    try {
      const r = await api.auditor.create({ from: period.from, to: period.to, documents, bills, tally });
      setResult({ ...r, period: p.period });
      for (const x of r.problems) toast.error(x);
    } catch (e) { toast.error(errorText(e)); } finally { setProgress(null); }
  };
  const email = async () => {
    if (!result) return;
    try {
      await api.auditor.email(result.zip, result.period);
      toast.info(`The ZIP file is copied. Press Ctrl+V in the email to attach it, then send.${state.prefs.auditorEmail ? '' : ' To fill in the address next time, save it in Settings > Auditor.'}`);
    } catch (e) { toast.error(errorText(e)); }
  };
  const open = (file: string) => api.app.open(file).catch((e) => toast.error(errorText(e)));
  const invoices = p?.counts.filter((c) => ['invoice', 'credit_note', 'debit_note'].includes(c.type)).reduce((n, c) => n + c.count, 0) ?? 0;

  return (
    <Page title="Auditor pack" subtitle="Everything your auditor needs for a period, in one folder and one ZIP file.">
      <div className="filters"><PeriodPicker value={period} onChange={setPeriod} /></div>
      {error && <Notice tone="bad">{error}</Notice>}
      {!p ? (!error && <Loading />) : (
        <>
          <div className="stats">
            <Stat label="Turnover (before GST)" value={inr0(p.turnover)} sub={p.period} />
            <Stat label="Gross profit" value={inr0(p.grossProfit)} tone={p.grossProfit < 0 ? 'bad' : undefined} />
            <Stat label="Net profit" value={inr0(p.netProfit)} tone={p.netProfit < 0 ? 'bad' : undefined} />
            <Stat label="Bills attached" value={p.billsAttached} sub={p.billsMissing ? <span className="warn-text">{p.billsMissing} missing</span> : 'None missing'} />
          </div>

          <div className="cols2">
            <Card title="Check before sending">
              <ul className="checks">
                {p.checks.map((c) => (
                  <li key={c.text} className={c.level}>
                    {c.level === 'ok' ? <CheckCircle2 size={17} aria-label="OK" /> : <TriangleAlert size={17} aria-label="Please check" />}
                    <span>{c.text}</span>
                    {c.level === 'warn' && c.report && <Button small onClick={() => void go(to(`/report/${c.report}`, { from: period.from, to: period.to }))}>Show</Button>}
                  </li>
                ))}
              </ul>
              <p className="quiet">You can still make the pack. Anything open is listed on its cover page.</p>
            </Card>
            <Card title="In this period">
              {p.counts.length === 0 ? <p className="quiet">There are no entries in this period.</p> : (
                <table className="table compact"><tbody>{p.counts.map((c) => <tr key={c.type} className="open" tabIndex={0} onClick={() => void go(`/list/${c.type}`)} onKeyDown={(e) => { if (e.key === 'Enter') void go(`/list/${c.type}`); }}><td>{c.label}</td><td className="r">{c.count}</td><td className="r strong">{inr(c.total)}</td></tr>)}</tbody></table>
              )}
            </Card>
          </div>

          <Card title="What goes in">
            <div className="pack-list">
              <Check checked disabled onChange={() => undefined} hint="Profit & Loss, Balance Sheet, Trial Balance, sales and purchase registers, cash and bank books, expenses, outstandings, stock and the Edit Log">Books of account (Excel)</Check>
              <Check checked disabled onChange={() => undefined} hint="GSTR-1 tables, GSTR-3B summary and the input credit register">GST working papers (Excel)</Check>
              <Check checked disabled onChange={() => undefined} hint="A summary, the checks above, and the main statements ready to print">Cover page and financial statements (PDF)</Check>
              <Check checked={documents} onChange={setDocuments} hint={`${invoices} file${invoices === 1 ? '' : 's'}, including credit and debit notes`}>A PDF of every invoice</Check>
              <Check checked={bills} onChange={setBills} hint="Named after their entry, so they are easy to find">Attached supplier bills and other files</Check>
              <Check checked={tally} onChange={setTally} hint="Ledgers and vouchers for Tally's Import screen. Ask your auditor to try them on a copy of the company first.">Tally import files (XML)</Check>
            </div>
            {progress ? (
              <div className="progress" role="status">
                <div className="meter"><i style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} /></div>
                <span>{progress.label} ({progress.done} of {progress.total})</span>
              </div>
            ) : <Button kind="primary" icon={PackageCheck} onClick={() => void create()}>Make the pack for {p.period}</Button>}
          </Card>

          {result && (
            <div ref={done}><Card className="pack-done" title={<><CheckCircle2 size={18} className="inline good-text" /> The pack for {result.period} is ready</>} subtitle={`${result.files} files, ${(result.size / 1048576).toFixed(1)} MB as a ZIP`}>
              <div className="quick">
                <Button kind="primary" icon={Mail} onClick={() => void email()}>Email it to {state.prefs.auditorName || 'the auditor'}</Button>
                <Button icon={FolderOpen} onClick={() => void open(result.folder)}>Open the folder</Button>
                <Button onClick={() => void api.app.reveal(result.zip)}>Show the ZIP file</Button>
                <Button onClick={() => void api.app.copyFile(result.zip).then(() => toast.ok('Copied. Press Ctrl+V in an email or chat to attach it.'))}>Copy the ZIP file</Button>
              </div>
              {result.size > 20 * 1048576 && <Notice tone="warn">This ZIP is too large for most email. Share it with Google Drive or a pen drive instead.</Notice>}
              <p className="quiet">Happy with this period? You can lock the books up to that date in <button type="button" className="link" onClick={() => void go('/settings/accounting')}>Settings</button>, so nothing in it changes by mistake.</p>
            </Card></div>
          )}
        </>
      )}
    </Page>
  );
}
