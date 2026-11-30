import { completeConfig, LAYOUTS } from '@shared/print/defaults';
import type { Template } from '@shared/types';
import { AppError, type Db, type Row } from '../db';
import { assertImage } from './settings';

const toTemplate = (r: Row): Template => ({
  id: r.id, name: r.name, layout: LAYOUTS[r.layout as Template['layout']] ? r.layout : 'classic',
  config: completeConfig(r.layout, JSON.parse(r.config)), isDefault: !!r.isDefault,
});

export const listTemplates = (db: Db): Template[] => db.all('SELECT * FROM templates ORDER BY id').map(toTemplate);

/** The chosen template, or the default one if it was deleted. */
export function getTemplate(db: Db, id?: number | null): Template {
  const r = (id ? db.get('SELECT * FROM templates WHERE id = ?', id) : undefined)
    ?? db.get('SELECT * FROM templates ORDER BY isDefault DESC, id LIMIT 1');
  return r ? toTemplate(r) : { id: 0, name: LAYOUTS.classic.name, layout: 'classic', config: LAYOUTS.classic.config, isDefault: true };
}

export function saveTemplate(db: Db, input: Partial<Template> & Pick<Template, 'name' | 'layout' | 'config'>): Template {
  return db.tx(() => {
    const name = input.name.replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!name) throw new AppError('Give this template a name.', 'name');
    if (!LAYOUTS[input.layout]) throw new AppError('Choose a layout.', 'layout');
    if (db.get('SELECT 1 FROM templates WHERE name = ? COLLATE NOCASE AND id <> ?', name, input.id ?? 0)) throw new AppError(`There is already a template called "${name}".`, 'name');
    const config = completeConfig(input.layout, input.config);
    assertImage(config.logo, 'logo');
    const values = { name, layout: input.layout, config: JSON.stringify(config) };
    let id = input.id ?? 0;
    if (id) {
      if (!db.get('SELECT 1 FROM templates WHERE id = ?', id)) throw new AppError('This template no longer exists.');
      db.update('templates', id, values);
    } else id = db.insert('templates', { ...values, isDefault: 0 });
    if (input.isDefault) setDefaultTemplate(db, id);
    return getTemplate(db, id);
  });
}

export function setDefaultTemplate(db: Db, id: number): void {
  db.tx(() => {
    if (!db.get('SELECT 1 FROM templates WHERE id = ?', id)) throw new AppError('This template no longer exists.');
    db.run('UPDATE templates SET isDefault = (id = ?)', id);
  });
}

export function removeTemplate(db: Db, id: number): void {
  db.tx(() => {
    const t = db.get('SELECT * FROM templates WHERE id = ?', id);
    if (!t) return;
    if (db.value<number>('SELECT COUNT(*) FROM templates') <= 1) throw new AppError('Keep at least one template.');
    // Documents that used it switch to the default template.
    db.run('DELETE FROM templates WHERE id = ?', id);
    if (t.isDefault) db.run('UPDATE templates SET isDefault = 1 WHERE id = (SELECT MIN(id) FROM templates)');
  });
}
