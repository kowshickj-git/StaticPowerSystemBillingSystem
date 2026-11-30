import { net, protocol } from 'electron';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The app's own private address, sps://. It serves three things and nothing else:
 *   sps://app/...          the program's screens
 *   sps://print/<token>    a page about to be printed or turned into a PDF (from memory)
 *   sps://file/<id>        an attached bill, for previewing
 */
export const SCHEME = 'sps';
const printPages = new Map<string, string>();

/** Must run before the app is ready. */
export function registerScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }]);
}

const APP_CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: sps:", "font-src 'self' data:",
  "frame-src 'self' sps: blob:", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ');
// Printed pages may use only what is inside them. They cannot run scripts or reach the internet.
const PRINT_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";

export interface ProtocolOptions {
  rendererDir: string;
  attachment: (id: number) => { file: string; mime: string } | null;
}

export function installProtocol(opts: ProtocolOptions): void {
  const root = path.resolve(opts.rendererDir);
  protocol.handle(SCHEME, async (request) => {
    const url = new URL(request.url);
    const name = decodeURIComponent(url.pathname).replace(/^\/+/, '');

    if (url.hostname === 'print') {
      const html = printPages.get(name);
      return html === undefined ? notFound()
        : new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PRINT_CSP, 'cache-control': 'no-store' } });
    }
    if (url.hostname === 'file') {
      const hit = /^\d+$/.test(name) ? opts.attachment(Number(name)) : null;
      if (!hit) return notFound();
      const res = await net.fetch(pathToFileURL(hit.file).toString());
      return new Response(res.body, {
        status: res.status,
        headers: { 'content-type': hit.mime, 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; object-src 'self'; plugin-types application/pdf" },
      });
    }
    if (url.hostname === 'app') {
      const file = path.resolve(root, name || 'index.html');
      if (file !== root && !file.startsWith(root + path.sep)) return notFound();
      const res = await net.fetch(pathToFileURL(file).toString()).catch(() => null);
      if (!res?.ok) return notFound();
      const headers = new Headers(res.headers);
      headers.set('content-security-policy', APP_CSP);
      headers.set('x-content-type-options', 'nosniff');
      return new Response(res.body, { status: 200, headers });
    }
    return notFound();
  });
}

const notFound = () => new Response('Not found', { status: 404 });

/** Makes a page available for printing. Call `done` when finished with it. */
export function servePrintPage(html: string): { url: string; done: () => void } {
  const token = randomUUID();
  printPages.set(token, html);
  return { url: `${SCHEME}://print/${token}`, done: () => printPages.delete(token) };
}
