import { execFile } from 'node:child_process';
import path from 'node:path';
import { APP_NAME } from './types';

/** Windows' own programs, always by their full path. */
const system = (...p: string[]): string => path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...p);
export const CMD = (): string => system('cmd.exe');

export interface Ran { code: number; out: string; problem: string }

/** Runs a program without showing a window. It never throws: a program that cannot start has code -1. */
export function run(file: string, args: string[], timeout = 60_000, env: NodeJS.ProcessEnv = process.env): Promise<Ran> {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout, env, maxBuffer: 1 << 26 }, (error, stdout, stderr) => {
      const e = error as (Error & { code?: number | string; killed?: boolean }) | null;
      const code = !e ? 0 : typeof e.code === 'number' ? e.code : -1;
      resolve({ code, out: String(stdout), problem: e ? (e.killed ? 'It took too long.' : `${e.message} ${stderr}`.trim()) : '' });
    });
  });
}

const reg = (...args: string[]): Promise<Ran> => run(system('reg.exe'), args);

/** The output of "reg query": each key with its values. */
export function parseReg(out: string): { key: string; values: Record<string, string> }[] {
  const keys: { key: string; values: Record<string, string> }[] = [];
  for (const line of out.split(/\r?\n/)) {
    const value = /^ {4}(.+?) {4}(REG_[A-Z_]+)(?: {4}(.*))?$/.exec(line);
    if (value) keys.at(-1) && (keys.at(-1)!.values[value[1]] = value[3] ?? '');
    else if (/^HKEY_/.test(line)) keys.push({ key: line.trim(), values: {} });
  }
  return keys;
}

/** Smart App Control: 0 off, 1 on, 2 still deciding. */
export async function smartAppControl(): Promise<number> {
  const r = await reg('query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy', '/v', 'VerifiedAndReputablePolicyState');
  return Number(parseReg(r.out)[0]?.values.VerifiedAndReputablePolicyState ?? 0) || 0;
}

const ARP = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';

/** The normal version, if it is set up here. */
export async function findMsi(): Promise<{ code: string; version: string } | null> {
  for (const root of ['HKCU', 'HKLM']) {
    const r = await reg('query', `${root}\\${ARP}`, '/s', '/f', APP_NAME, '/d', '/e', '/reg:64');
    for (const { key } of parseReg(r.out)) {
      const code = /\\(\{[0-9A-F-]{36}\})$/i.exec(key)?.[1];
      if (!code) continue;
      const v = parseReg((await reg('query', key, '/reg:64')).out)[0]?.values;
      if (v?.DisplayName === APP_NAME) return { code, version: (v.DisplayVersion ?? '0').replace(/^(\d+\.\d+\.\d+)\.0$/, '$1') };
    }
  }
  return null;
}

const msi = (args: string[], log: string): Promise<Ran> => run(system('msiexec.exe'), [...args, '/qn', '/norestart', '/l*v', log], 20 * 60_000);
export const installMsi = (file: string, log: string): Promise<Ran> => msi(['/i', file], log);
export const removeMsi = (code: string, log: string): Promise<Ran> => msi(['/x', code], log);

/** What an installer's result means. null = it worked. */
export function msiProblem(r: Ran): { blocked: boolean; text: string } | null {
  const no = (text: string, blocked = false) => ({ text, blocked });
  switch (r.code) {
    case 0: case 1641: case 3010: return null;
    case 1601: return no('The Windows Installer did not answer. Restart the computer, and try again.');
    case 1602: return no('The installation was cancelled.');
    case 1618: return no('Windows is installing something else at the moment. Wait until it has finished, and try again.');
    case 1625: case 1643: case 1718: case 2503: case 1260: case 4551: return no('Windows does not allow this installer here.', true);
    case 1638: return no('Another version is already installed. Remove it in Settings > Apps, and try again.');
    case -1: return no(r.problem || 'The Windows Installer could not be started.', true);
    default: return no(`The Windows Installer stopped with code ${r.code}.`);
  }
}

/** The entry in Settings > Apps for the local version. */
export async function register(key: string, values: Record<string, string | number>): Promise<boolean> {
  for (const [name, value] of Object.entries(values)) {
    const r = await reg('add', key, '/v', name, '/t', typeof value === 'number' ? 'REG_DWORD' : 'REG_SZ', '/d', String(value), '/f');
    if (r.code !== 0) return false;
  }
  return true;
}
export const unregister = async (key: string): Promise<void> => { await reg('delete', key, '/f'); };
