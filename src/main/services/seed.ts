import { STARTER_LEDGERS, SYSTEM_LEDGERS } from '@shared/accounts';
import { stateFromGstin } from '@shared/gst';
import { LAYOUT_IDS, LAYOUTS } from '@shared/print/defaults';
import type { Company } from '@shared/types';
import type { Db } from '../db';
import { migrate } from '../schema';
import { audit } from './audit';
import { saveParty } from './masters';
import { EMPTY_COMPANY, saveCompany, savePrefs, writeSetting } from './settings';

/** Sets up the accounts, invoice templates and settings every company starts with. */
export function initBooks(db: Db, company: Partial<Company> & { name: string }): void {
  migrate(db);
  if (db.value('SELECT COUNT(*) FROM ledgers') > 0) return;
  db.tx(() => {
    const taken = new Set<string>();
    for (const l of SYSTEM_LEDGERS) { db.insert('ledgers', { ...l }); taken.add(l.name.toLowerCase()); }
    for (const l of STARTER_LEDGERS) if (!taken.has(l.name.toLowerCase())) db.insert('ledgers', { ...l });
    for (const layout of LAYOUT_IDS) {
      db.insert('templates', { name: LAYOUTS[layout].name, layout, config: JSON.stringify(LAYOUTS[layout].config), isDefault: layout === 'classic' });
    }
    const stateCode = company.stateCode || stateFromGstin(company.gstin ?? '');
    writeSetting(db, 'company', { ...EMPTY_COMPANY, name: company.name, stateCode });
    audit(db, 'created', 'company', null, company.name);
    saveCompany(db, { ...company, stateCode });
    savePrefs(db, {});
    saveParty(db, { name: 'Cash Customer', kind: 'customer', stateCode, creditDays: 0, notes: 'For walk-in sales. You can type the real name on each invoice.' });
  });
}
