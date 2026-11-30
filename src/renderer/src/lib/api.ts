import type { Api } from '../../../main/api';
import type { Bridge } from '../../../preload';

declare global {
  interface Window { sps: Bridge }
}

/** The main process's functions, seen from the screens: same names and types, always a promise. */
type Client = {
  [G in keyof Api]: {
    [M in keyof Api[G]]: Api[G][M] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never;
  };
};

export class ApiError extends Error {
  constructor(message: string, readonly field?: string) {
    super(message);
  }
}

const groups = new Map<string, unknown>();
export const api = new Proxy({} as Client, {
  get(_t, group: string) {
    if (!groups.has(group)) {
      groups.set(group, new Proxy({}, {
        get: (_g, method: string) => async (...args: unknown[]) => {
          const reply = (await window.sps.call(`${group}.${method}`, args)) as { ok: true; value: unknown } | { ok: false; message: string; field?: string };
          if (reply.ok) return reply.value;
          throw new ApiError(reply.message, reply.field);
        },
      }));
    }
    return groups.get(group);
  },
});

export type AppState = Awaited<ReturnType<Client['app']['state']>>;
export type Masters = Awaited<ReturnType<Client['masters']['all']>>;
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
