import type ExcelJS from 'exceljs';
import type JSZip from 'jszip';
import type * as PdfLib from 'pdf-lib';

/**
 * The Excel, ZIP and PDF libraries are large and most days start without needing them, so
 * each one loads the first time it is used. The app opens faster and takes less memory.
 */
let excel: typeof ExcelJS | undefined;
let zip: typeof JSZip | undefined;
let pdf: typeof PdfLib | undefined;

export const excelLib = (): typeof ExcelJS => (excel ??= require('exceljs') as typeof ExcelJS);
export const zipLib = (): typeof JSZip => (zip ??= require('jszip') as typeof JSZip);
export const pdfLib = (): typeof PdfLib => (pdf ??= require('pdf-lib') as typeof PdfLib);
