import { ArchiveRestore, FlaskConical, Zap } from 'lucide-react';
import { useState } from 'react';
import { stateFromGstin } from '@shared/gst';
import { api, errorText } from '../lib/api';
import { go } from '../lib/router';
import { enterMovesOn } from '../lib/state';
import { toast } from '../ui/dialogs';
import { Button, Card, Field, Input, TextArea } from '../ui/kit';
import { GstinInput, gstinHint, StateSelect, useForm } from './forms';

/** The first page on a new computer: set up a company, bring one over, or look around. */
export function Welcome({ onDone }: { onDone: () => Promise<void> }) {
  const f = useForm({ name: '', gstin: '', stateCode: '', address: '', city: '', pincode: '', phone: '', email: '' });
  const [busy, setBusy] = useState<'backup' | 'demo' | null>(null);
  const v = f.value;
  const g = gstinHint(v.gstin);
  const done = async (message: string) => {
    await go('/', { force: true });
    await onDone();
    toast.ok(message);
  };
  const create = () => f.submit(async () => {
    await api.companies.create(v);
    await done(`${v.name.trim()} is ready`);
  });
  const other = async (which: 'backup' | 'demo', work: () => Promise<boolean>, message: string) => {
    if (busy || f.busy) return;
    setBusy(which);
    try {
      if (await work()) await done(message);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="welcome">
      <header className="topbar"><div className="brand-mark"><span className="bolt"><Zap size={16} fill="currentColor" /></span><span><b>Static Power System</b><small>Billing Software</small></span></div></header>
      <main className="welcome-body">
        <div className="welcome-head">
          <h1>Welcome</h1>
          <p>Set up your company once, and you can make your first invoice straight away. Everything can be changed later in Settings.</p>
        </div>
        <div className="welcome-cols">
          <form className="card" onKeyDown={enterMovesOn} onSubmit={(e) => { e.preventDefault(); void create(); }} noValidate>
            <div className="card-head"><div><h2>Your company</h2><p>These details print on your invoices.</p></div></div>
            <div className="grid2">
              <Field label="Company name" required span={2} error={f.err('name')}><Input autoFocus value={v.name} maxLength={120} onChange={(e) => f.set({ name: e.target.value })} /></Field>
              <Field label="GSTIN" error={f.err('gstin') ?? g.error} hint={v.gstin ? g.hint : 'Leave blank if you are not registered'}>
                <GstinInput value={v.gstin} onChange={(gstin) => f.set({ gstin, ...(gstin.length === 15 && stateFromGstin(gstin) ? { stateCode: stateFromGstin(gstin) } : {}) })} />
              </Field>
              <Field label="State" required error={f.err('stateCode')} hint="Decides between CGST + SGST and IGST"><StateSelect value={v.stateCode} disabled={v.gstin.length === 15 && !g.error} onChange={(stateCode) => f.set({ stateCode })} /></Field>
              <Field label="Address" span={2} hint="Each line prints on its own line"><TextArea rows={3} value={v.address} onChange={(e) => f.set({ address: e.target.value })} /></Field>
              <Field label="City"><Input value={v.city} onChange={(e) => f.set({ city: e.target.value })} /></Field>
              <Field label="PIN code"><Input value={v.pincode} maxLength={10} onChange={(e) => f.set({ pincode: e.target.value })} /></Field>
              <Field label="Phone"><Input value={v.phone} onChange={(e) => f.set({ phone: e.target.value })} /></Field>
              <Field label="Email"><Input type="email" value={v.email} onChange={(e) => f.set({ email: e.target.value })} /></Field>
            </div>
            <div className="welcome-save"><Button kind="primary" type="submit" data-enter-stop busy={f.busy} disabled={!!busy}>Create my books</Button></div>
          </form>
          <div>
            <Card title="Already use it on another computer?">
              <p>Make a full backup there, in Settings &gt; Backup and restore. Then choose that file here.</p>
              <div className="quick"><Button icon={ArchiveRestore} busy={busy === 'backup'} disabled={f.busy} onClick={() => void other('backup', () => api.companies.fromBackup(), 'Your books are ready')}>Choose a backup file</Button></div>
            </Card>
            <Card title="Just looking?">
              <p>Open a demo company with made-up invoices, purchases and payments. You can set up your own company at any time.</p>
              <div className="quick"><Button icon={FlaskConical} busy={busy === 'demo'} disabled={f.busy} onClick={() => void other('demo', async () => { await api.companies.demo(); return true; }, 'Demo company ready')}>Open the demo company</Button></div>
            </Card>
            <p className="quiet welcome-note">Your data stays on this computer. It leaves only when you share, email or back up a file.</p>
          </div>
        </div>
      </main>
    </div>
  );
}
