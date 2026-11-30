import { BrowserWindow } from 'electron';
import { paginate } from '@shared/print/paginate';
import { servePrintPage } from './protocol';

export interface PdfOptions {
  landscape?: boolean;
  /** Reports flow over pages with margins and page numbers. Invoices already come as full A4 sheets. */
  report?: boolean;
}

/** Turns finished HTML pages into PDFs, pictures or paper, using a hidden, locked-down window. */
export interface Printer {
  pdf(html: string, options?: PdfOptions): Promise<Buffer>;
  png(html: string): Promise<Buffer>;
  print(html: string, options?: PdfOptions): Promise<boolean>;
}

const A4_WIDTH = 794;
const A4_HEIGHT = 1123;
/** Pictures are drawn at this many times normal size so they stay sharp on phones. */
const PICTURE_ZOOM = 1.5;

async function withPage<T>(html: string, work: (win: BrowserWindow, pages: number) => Promise<T>, zoom = 1): Promise<T> {
  const page = servePrintPage(html);
  const win = new BrowserWindow({
    show: false, width: Math.ceil(A4_WIDTH * zoom), height: Math.ceil(A4_HEIGHT * zoom), useContentSize: true, frame: false, backgroundColor: '#ffffff',
    enableLargerThanScreen: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false, zoomFactor: zoom },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  try {
    await win.loadURL(page.url);
    const pages = (await win.webContents.executeJavaScript(`(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
      return (${paginate.toString()})(document);
    })()`)) as number;
    return await work(win, pages);
  } finally {
    page.done();
    if (!win.isDestroyed()) win.destroy();
  }
}

const REPORT_MARGINS = { top: 0.45, bottom: 0.55, left: 0.4, right: 0.4 };
const NO_MARGINS = { top: 0, bottom: 0, left: 0, right: 0 };

export const printer: Printer = {
  pdf: (html, options = {}) => withPage(html, (win) => win.webContents.printToPDF({
    printBackground: true, pageSize: 'A4', landscape: !!options.landscape, preferCSSPageSize: !options.report,
    margins: options.report ? REPORT_MARGINS : NO_MARGINS,
    ...(options.report ? {
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: '<div style="font:8px Segoe UI,Arial,sans-serif;color:#555;width:100%;padding:0 10mm;text-align:right">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
    } : {}),
  })),

  png: (html) => withPage(html, async (win, pages) => {
    win.webContents.setZoomFactor(PICTURE_ZOOM);
    win.setContentSize(Math.ceil(A4_WIDTH * PICTURE_ZOOM), Math.ceil(A4_HEIGHT * PICTURE_ZOOM * Math.max(1, pages)));
    // A hidden window draws nothing by itself; capturePage makes it draw one frame.
    await win.webContents.capturePage();
    const image = await win.webContents.capturePage();
    if (image.isEmpty()) throw new Error('The picture could not be created.');
    return image.toPNG();
  }, PICTURE_ZOOM),

  print: (html, options = {}) => withPage(html, (win) => new Promise<boolean>((resolve, reject) => {
    win.webContents.print(
      { silent: false, printBackground: true, pageSize: 'A4', landscape: !!options.landscape, margins: options.report ? { marginType: 'default' } : { marginType: 'none' } },
      (ok, reason) => {
        if (ok) resolve(true);
        else if (/cancel/i.test(reason)) resolve(false);
        else reject(new Error(`The printer reported a problem: ${reason || 'unknown'}`));
      },
    );
  })),
};
