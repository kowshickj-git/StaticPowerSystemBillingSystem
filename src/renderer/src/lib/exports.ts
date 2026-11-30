import type { CopyKind } from '@shared/print';
import type { ReportParams } from '@shared/types';
import { api, errorText, type AppState } from './api';
import { toast } from '../ui/dialogs';

const KIND = { pdf: 'PDF', xlsx: 'Excel file', png: 'Picture', csv: 'CSV file' } as const;
export const baseName = (file: string): string => file.split(/[\\/]/).pop() ?? file;

/** Reports where a file was saved, and opens it when that is switched on. */
export async function announce(file: string | null, kind: keyof typeof KIND, state: AppState, open = state.prefs.openAfterExport): Promise<void> {
  if (!file) return;
  const failed = (e: unknown) => toast.error(errorText(e));
  toast.ok(`${KIND[kind]} saved: ${baseName(file)}`, [
    { label: 'Open', run: () => void api.app.open(file).catch(failed) },
    { label: 'Show in folder', run: () => void api.app.reveal(file).catch(failed) },
  ]);
  if (open) await api.app.open(file).catch(failed);
}

export interface DocExport { templateId?: number | null; copies?: CopyKind[]; sign?: boolean }

export async function exportDocument(id: number, format: 'pdf' | 'xlsx' | 'png', state: AppState, opt: DocExport = {}, choose = false): Promise<void> {
  const file = choose ? await api.docs.saveAs(id, format, opt) : await api.docs.save(id, format, opt);
  await announce(file, format, state);
}

export async function exportReport(id: string, params: ReportParams, format: 'pdf' | 'xlsx' | 'csv', state: AppState, choose = false): Promise<void> {
  const file = choose ? await api.reports.saveAs(id, params, format) : await api.reports.save(id, params, format);
  await announce(file, format, state);
}
