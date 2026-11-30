// Uses the real app the way a person does: npm run test:app
// It works in its own temporary folders. Files, links, the clipboard and Windows
// dialogs are replaced, so nothing opens on your desktop and no real data is touched.
// OFFSCREEN=1 keeps the window out of sight, for testing while you work.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import ExcelJS from 'exceljs';
import { _electron } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sps-app-'));
const shots = process.env.SHOTS ?? '';
const electron = createRequire(import.meta.url)('electron');
const exe = process.env.APP_EXE ?? process.env.APP_ELECTRON ?? electron;
const problems = [];
let app;
let page;
let room = 'first'; // Each computer in this test has its own folders.

const dataDir = () => path.join(base, room, 'data');
const docsDir = () => path.join(base, room, 'docs');

/** Puts the made-up sample company where the app will find it. */
async function makeBooks() {
  const outfile = path.join(root, '.cache', 'tests', 'make-books.cjs');
  await build({ entryPoints: [path.join(root, 'tests', 'make-books.ts')], outfile, bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'], alias: { '@shared': path.join(root, 'src/shared') }, logLevel: 'error' });
  execFileSync(electron, [outfile, dataDir(), docsDir()], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_NO_WARNINGS: '1' }, stdio: 'inherit' });
}

async function start(ready = '.page-title h1') {
  const env = { ...process.env, SPS_DATA_DIR: dataDir(), SPS_DOCS_DIR: docsDir() };
  delete env.ELECTRON_RUN_AS_NODE;
  // The window may be hidden behind others while this runs, and must keep working.
  const flags = ['--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'];
  app = await _electron.launch({ executablePath: exe, args: [...(process.env.APP_EXE ? [] : [process.env.APP_DIR ?? root]), ...flags], env });
  await app.evaluate(({ shell, dialog }) => {
    globalThis.opened = [];
    globalThis.choose = [];
    shell.openPath = async (p) => { globalThis.opened.push(p); return ''; };
    shell.openExternal = async (u) => { globalThis.opened.push(u); };
    shell.showItemInFolder = (p) => { globalThis.opened.push(p); };
    dialog.showOpenDialog = async () => { const filePaths = globalThis.choose; globalThis.choose = []; return { canceled: !filePaths.length, filePaths }; };
    dialog.showSaveDialog = async (_w, o) => ({ canceled: false, filePath: o.defaultPath });
    dialog.showMessageBoxSync = () => 1;
    const cp = process.getBuiltinModule('node:child_process');
    const real = cp.execFile;
    cp.execFile = (file, args, opt, done) => (args.join(' ').includes('Set-Clipboard') ? (globalThis.opened.push(`clip:${opt.env.SPS_FILE}`), done(null, '', '')) : real(file, args, opt, done));
  });
  page = await app.firstWindow();
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  await resize(1536, 816);
  await page.waitForSelector(ready);
}
const resize = (width, height) => app.evaluate(({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0].setBounds(b), { x: process.env.OFFSCREEN ? -5000 : 0, y: 0, width, height });
const opened = () => app.evaluate(() => globalThis.opened.splice(0));
const choose = (...files) => app.evaluate((_e, f) => { globalThis.choose = f; }, files);
const goto = async (hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(350); };
const shot = async (name, wait = 500) => { if (shots) { await page.waitForTimeout(wait); await page.screenshot({ path: path.join(shots, `${name}.png`) }); } };
const button = (name, exact = false) => page.getByRole('button', name instanceof RegExp ? { name } : { name, exact });
const dialog = () => page.locator('[data-dialog]').last();
const title = async () => (await page.locator('h1').first().innerText()).replace(/\s+/g, ' ').trim();
const toast = async (text) => { await page.locator('.toast', { hasText: text }).first().waitFor({ timeout: 20_000 }); };
const pick = async (box, text) => { await box.click(); await box.fill(text); await page.waitForTimeout(120); await page.keyboard.press('Enter'); await page.waitForTimeout(120); };
const openInvoice = (number) => page.locator('table').getByText(number, { exact: true }).click();
const menu = async (open, item) => { await button(open).last().click(); await page.getByRole('menuitem', { name: item }).click(); };

/** A mistake is explained once, next to its box, and the cursor goes there. */
async function mistake(text, label) {
  await page.locator('.field-error', { hasText: text }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.closest('.field')?.querySelector('label')?.textContent), label, 'the cursor goes to the box with the mistake');
  assert.equal(await page.locator('.toast', { hasText: text }).count(), 0, 'one message is enough');
}

let passed = 0;
async function step(name, work) {
  const before = problems.length;
  try {
    await work();
    assert.deepEqual(problems.slice(before), [], 'no errors in the window');
    passed++;
    console.log(`ok   ${name}`);
  } catch (e) {
    if (shots) await page.screenshot({ path: path.join(shots, 'FAILED.png') }).catch(() => undefined);
    console.log(`FAIL ${name}`);
    console.log(await page.locator('.toast, .notice.bad, .field-error').allInnerTexts().catch(() => ''));
    throw e;
  }
}

try {
  await start('.welcome h1');

  await step('a new computer starts on the Welcome page, with nothing built in', async () => {
    assert.equal(await title(), 'Welcome');
    assert.deepEqual(await page.locator('.welcome input').evaluateAll((all) => all.map((x) => x.value).filter(Boolean)), []);
    await shot('30-welcome');
    // Mistakes are explained next to their boxes, and nothing is created.
    await button('Create my books').click();
    await mistake('Enter the company name.', 'Company name');
    await page.getByLabel('Company name').fill('First Firm');
    await button('Create my books').click();
    await mistake('Choose your state.', 'State');
    await page.getByLabel('GSTIN').fill('33aaapa0000a1zf');
    await page.getByText('typing mistake').waitFor();
    await page.getByLabel('GSTIN').fill('33aaapa0000a1ze');
    await page.getByText('Valid. Tamil Nadu').waitFor();
    assert.equal(await page.getByLabel('State').inputValue(), '33');
    await page.getByLabel('City').fill('Chennai');
    await page.getByLabel('Phone').fill('98000 00000');
    // A cancelled file window changes nothing.
    await button('Choose a backup file').click();
    await page.waitForTimeout(300);
    assert.equal(await title(), 'Welcome');
    await page.getByLabel('Email').press('Enter');
    await page.keyboard.press('Enter');
    await toast('First Firm is ready');
    await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Dashboard');
    assert.match(await page.locator('.start').innerText(), /Add your bank account[\s\S]*FF\/26-27\/1/);
    assert.match(await page.locator('.stats.main').innerText(), /Turnover[\s\S]*₹0/);
  });

  await step('the window opens the way it was left, and text can be made bigger', async () => {
    const size = () => page.evaluate(() => Math.round(window.outerWidth / window.innerWidth * 100));
    // Real key presses, the way Windows sends them.
    const key = async (keyCode) => {
      await app.evaluate(({ BrowserWindow }, k) => { for (const type of ['keyDown', 'keyUp']) BrowserWindow.getAllWindows()[0].webContents.sendInputEvent({ type, keyCode: k, modifiers: ['control'] }); }, keyCode);
      await page.waitForTimeout(300);
    };
    const normal = await size();
    await key('=');
    await key('=');
    assert.ok((await size()) > normal, 'Ctrl + makes everything bigger');
    await key('0');
    assert.equal(await size(), normal);
    await key('-');
    assert.ok((await size()) < normal, 'Ctrl - makes everything smaller');
    await key('0');
    await resize(1300, 700);
    await page.waitForTimeout(300);
    await app.close();
    const left = JSON.parse(fs.readFileSync(path.join(dataDir(), 'window.json'), 'utf8'));
    assert.deepEqual([left.bounds.width, left.bounds.height, left.maximized], [1300, 700, false]);
    await start();
    assert.equal(await page.locator('.company-name').innerText(), 'First Firm');
  });

  await app.close();
  room = 'office';
  await makeBooks();
  await start();

  await step('the dashboard shows the books and what is left to set up', async () => {
    assert.equal(await title(), 'Dashboard');
    assert.match(await page.locator('.start').innerText(), /SPS\/26-27\/76/);
    assert.match(await page.locator('.stats.main').innerText(), /90,000/);
    assert.match(await page.locator('.notice.warn').first().innerText(), /no purchases are entered/);
    await goto('#/list/invoice');
    assert.match(await page.locator('table').innerText(), /SPS\/26-27\/75[\s\S]*1,06,200\.00/);
  });

  await step('an invoice: customer and item added on the way, words and tax fill in', async () => {
    await page.keyboard.press('F8');
    await page.getByLabel('Invoice no.').waitFor();
    assert.equal(await page.getByLabel('Invoice no.').inputValue(), 'SPS/26-27/76');
    // Saving too early says what is missing and goes to that box.
    await page.keyboard.press('Control+s');
    await page.getByText('Choose a customer.').first().waitFor();

    await page.keyboard.press('Alt+c');
    await dialog().getByLabel('Name', { exact: true }).waitFor();
    await page.keyboard.press('Control+s');
    await mistake('Enter a name.', 'Name');
    await dialog().getByLabel('Name', { exact: true }).fill('Kaveri Hospitals');
    await dialog().getByLabel('GSTIN', { exact: true }).fill('27aapfu0939f1zx');
    await dialog().getByText('typing mistake').waitFor();
    await dialog().getByLabel('GSTIN', { exact: true }).fill('27aapfu0939f1zv');
    await dialog().getByText('Valid. Maharashtra').waitFor();
    await dialog().getByLabel('Phone').fill('98765 43210');
    await page.keyboard.press('Control+s');
    await toast('Kaveri Hospitals saved');
    assert.equal(await title(), 'New invoice', 'saving the customer did not save the invoice');

    const item = page.getByLabel('Item 1');
    await item.click();
    await page.keyboard.type('10kVA Online UPS');
    await page.getByText('Save as a new item').click();
    await dialog().getByLabel('HSN code').fill('8504');
    await dialog().getByLabel('Selling price (before GST)').fill('86000');
    await dialog().getByLabel('Opening quantity').fill('5');
    await dialog().getByLabel('Cost of one unit').fill('70000');
    await shot('40-new-item');
    await page.keyboard.press('Control+s');
    await toast('10kVA Online UPS saved');
    await page.getByLabel('Quantity').first().click();
    await page.keyboard.type('6');
    await page.getByText('Only 5 in stock').waitFor();
    await page.getByLabel('Quantity').first().fill('2');
    await page.keyboard.press('Enter'); // Enter moves to the next box
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Unit');

    // Another state, so IGST: 1,72,000 + 30,960.
    assert.match(await page.locator('.totals').innerText(), /IGST 18%\s*30,960\.00/);
    assert.equal(await page.locator('.words-box b').innerText(), 'INR Two Lakh Two Thousand Nine Hundred Sixty Only');
    const preview = page.frameLocator('.preview iframe[aria-hidden=false]');
    if (await page.locator('.preview-pane').count()) await preview.getByText('INR Two Lakh Two Thousand Nine Hundred Sixty Only').waitFor();
    await page.keyboard.press('Control+s');
    await toast('Invoice SPS/26-27/76 saved');
    assert.match(await title(), /SPS\/26-27\/76 Unpaid/);
    await page.keyboard.press('F8');
    await page.waitForFunction(() => document.querySelector('.doc-facts input')?.value === 'SPS/26-27/77');
  });

  await step('unsaved work is never lost by accident', async () => {
    await page.getByLabel("Buyer's Ref.").fill('Do not lose me');
    await page.getByRole('button', { name: 'Customers', exact: true }).click();
    await dialog().getByText('Leave without saving?').waitFor();
    await shot('41-unsaved');
    await dialog().getByRole('button', { name: 'Stay here' }).click();
    assert.equal(await page.getByLabel("Buyer's Ref.").inputValue(), 'Do not lose me');
    await page.evaluate(() => history.back());
    await dialog().getByText('Leave without saving?').waitFor();
    await dialog().getByRole('button', { name: 'Leave without saving' }).click();
    await page.waitForFunction(() => !document.querySelector('.editor'));
  });

  const docs = path.join(docsDir(), 'Static Power System Billing Software', 'SAMPLE POWER SYSTEMS');
  const invoices = path.join(docs, 'FY 2026-27', 'Invoices');
  const moved = path.join(base, 'carried on a pen drive.zip');

  await step('PDF, Excel and picture save under automatic names and never overwrite', async () => {
    await goto('#/list/invoice');
    await openInvoice('SPS/26-27/76');
    await page.waitForSelector('.view-page');
    const today = new Date();
    const stamp = `${String(today.getDate()).padStart(2, '0')}-${String(today.getMonth() + 1).padStart(2, '0')}-${today.getFullYear()}`;
    const name = `SPS-26-27-76_Kaveri Hospitals_${stamp}`;
    await button('PDF', true).click();
    await toast(`PDF saved: ${name}.pdf`);
    await button('PDF', true).click();
    await toast(`PDF saved: ${name} (2).pdf`);
    await button('Excel', true).click();
    await toast(`Excel file saved: ${name}.xlsx`);
    await menu('More', 'Save as a picture');
    await toast(`Picture saved: ${name}.png`);
    const files = fs.readdirSync(invoices).sort();
    assert.deepEqual(files, [`${name} (2).pdf`, `${name}.pdf`, `${name}.png`, `${name}.xlsx`].sort());
    assert.ok(fs.readFileSync(path.join(invoices, `${name}.pdf`)).subarray(0, 5).toString() === '%PDF-');
    assert.ok(fs.statSync(path.join(invoices, `${name}.png`)).size > 30_000, 'the picture is not blank');
    assert.equal((await opened()).filter((p) => p.endsWith('.pdf')).length, 2, 'each PDF opens after saving');

    await menu('Send', 'WhatsApp');
    await toast('The PDF is copied');
    const [clip, link] = (await opened()).filter((x) => /^clip:|^https:/.test(x));
    assert.match(clip, /\.pdf$/);
    assert.match(link, /^https:\/\/wa\.me\/919876543210\?text=Dear%20Kaveri%20Hospitals/);
  });

  await step('money received settles the invoice, and the paid amount is protected', async () => {
    await button('Record money received').click();
    await page.waitForFunction(() => document.querySelector('[data-dialog] input.big')?.value === '2,02,960.00');
    await dialog().getByLabel('Amount received').fill('200000');
    await dialog().getByText('INR Two Lakh Only').waitFor();
    await button('Add TDS or a discount').click();
    await dialog().getByLabel('TDS they deducted').fill('1720');
    await shot('42-receipt');
    await page.keyboard.press('Control+s');
    await toast('Receipt REC/26-27/1 saved');
    await page.locator('.pill', { hasText: 'Part paid' }).waitFor();
    assert.match(await page.locator('.view-side').innerText(), /Balance\s*₹1,240\.00/);

    await page.keyboard.press('Control+e');
    await page.getByLabel('Quantity').first().fill('1');
    await page.keyboard.press('Control+s');
    await page.locator('.notice.bad', { hasText: '2,01,720.00 is already adjusted' }).waitFor();
    await button('Cancel', true).click();
    await dialog().getByRole('button', { name: 'Leave without saving' }).click();
  });

  await step('a purchase bill with its copy attached, and gross profit becomes real', async () => {
    const bill = path.join(base, 'supplier bill.pdf');
    fs.writeFileSync(bill, '%PDF-1.4 sample');
    await page.keyboard.press('F9');
    await page.getByPlaceholder("Type the supplier's name").fill('Delta Power');
    await page.getByText('Add supplier "Delta Power"').click();
    await dialog().getByLabel('GSTIN', { exact: true }).fill('33BBBPB1111B1Z1');
    await page.keyboard.press('Control+s');
    // That GSTIN already belongs to a customer, which is allowed: a firm can be both.
    await toast('Delta Power saved');
    await page.getByLabel("Supplier's bill no.").fill('DP/101');
    await pick(page.getByLabel('Item 1'), '10kva');
    await page.getByLabel('Rate before GST').first().fill('72000');
    await choose(bill);
    await button('Attach').click();
    await page.getByText('Attached when you save').waitFor();
    await shot('43-purchase');
    await page.keyboard.press('Control+s');
    await toast('Purchase bill PUR/26-27/1 saved');
    await button('supplier bill.pdf', true).waitFor();
    await goto('#/');
    // Sales 90,000 + 1,72,000. Cost of 2 units at (5 x 70,000 + 72,000) / 6 = 1,40,666.67 from the moving average,
    // or 1,40,000 if the sale comes first. Same-day purchases always count first.
    assert.match(await page.locator('.stats.main').innerText(), /Gross profit\s*₹1,21,333/);
    await shot('44-dashboard');
  });

  await step('expense, transfer and journal, using the Tally keys', async () => {
    await goto('#/funds');
    await button('Expense').last().click();
    await pick(dialog().getByLabel('Expense 1'), 'rent');
    await dialog().getByLabel('Amount', { exact: true }).fill('9000+500');
    await dialog().getByText('INR Nine Thousand Five Hundred Only').waitFor();
    // There is no cash yet, so it says so. It is only a warning, and the entry can still be saved.
    await dialog().getByText('Cash only has ₹0.00').waitFor();
    await shot('45-expense');
    await page.keyboard.press('Control+s');
    await toast('Expense EXP/26-27/1 saved');
    await goto('#/');
    await page.getByText('Cash is at -₹9,500.00').waitFor();

    await page.keyboard.press('F4');
    await dialog().getByLabel('Amount').fill('25000');
    await page.keyboard.press('Control+s');
    await toast('Transfer CON/26-27/1 saved');

    await page.keyboard.press('F7');
    await pick(dialog().getByLabel('Account 1'), 'depreciation');
    await dialog().getByLabel('Debit').first().fill('1200');
    await pick(dialog().getByLabel('Account 2'), 'computers');
    assert.equal(await dialog().getByLabel('Credit').nth(1).inputValue(), '1,200.00', 'the second line balances itself');
    await shot('46-journal');
    await page.keyboard.press('Control+s');
    await toast('Journal entry JV/26-27/1 saved');

    // Closing a panel with unsaved work asks first.
    await page.keyboard.press('F5');
    await dialog().getByLabel('Amount paid').fill('10');
    await page.keyboard.press('Escape');
    await dialog().getByText('Close without saving?').waitFor();
    await dialog().getByRole('button', { name: 'Close without saving' }).click();
    await page.waitForFunction(() => !document.querySelector('[data-dialog]'));
  });

  await step('credit note from an invoice, then cancel and restore it', async () => {
    await goto('#/list/invoice');
    await openInvoice('SPS/26-27/75');
    await page.waitForSelector('.view-page');
    await menu('More', 'Make a credit note');
    await page.waitForSelector('.editor');
    await page.getByLabel('Quantity').first().fill('1');
    await page.keyboard.press('Control+s');
    await toast('Credit note CN/26-27/1 saved');
    assert.match(await page.locator('.view-side').innerText(), /SPS\/26-27\/75\s*₹53,100\.00/);
    await menu('More', 'Cancel this credit note');
    await dialog().getByLabel('Reason (optional)').fill('Test');
    await dialog().getByRole('button', { name: 'Cancel this credit note' }).click();
    await page.locator('.pill', { hasText: 'Cancelled' }).waitFor();
    await shot('47-cancelled', 1200);
    await page.getByRole('button', { name: 'Restore', exact: true }).click();
    await toast('CN/26-27/1 restored');
  });

  await step('quotation turns into an invoice in one click', async () => {
    await goto('#/new/quotation');
    await pick(page.getByPlaceholder("Type the customer's name"), 'example b');
    await pick(page.getByLabel('Item 1'), '6kva');
    await page.keyboard.press('Control+s');
    await toast('Quotation QTN/26-27/1 saved');
    await button('Make an invoice').click();
    await page.waitForFunction(() => document.querySelector('.doc-facts input')?.value === 'SPS/26-27/77');
    await page.keyboard.press('Control+s');
    await toast('Invoice SPS/26-27/77 saved');
    await button('Quotation QTN/26-27/1').click();
    await page.locator('.pill', { hasText: 'Converted' }).waitFor();
  });

  await step('e-Way bill: the form is filled in, checked, and saved as a file for the portal', async () => {
    await goto('#/settings/eway');
    assert.equal(await page.getByLabel('Going to another state').inputValue(), '50,000.00');
    assert.equal(await page.getByLabel('Moving inside Tamil Nadu').inputValue(), '1,00,000.00');
    await shot('70-eway-settings');
    await goto('#/list/invoice');
    await openInvoice('SPS/26-27/75');
    const card = page.locator('.eway-card');
    await card.getByText('Goods worth ₹1,06,200 are going to Puducherry').waitFor();
    await shot('71-eway-card');
    await button('Make the e-Way bill file').click();
    assert.equal(await dialog().getByLabel('City or town').inputValue(), 'Puducherry');
    assert.equal(await dialog().getByLabel('PIN code').inputValue(), '605001');
    await dialog().getByText('Billed to EXAMPLE BUYERS, Tamil Nadu').waitFor();
    await dialog().getByText('Still needed (1)').waitFor();
    await button('Make the file').click();
    await mistake("Enter the vehicle number, or the transporter's ID", 'Vehicle number');
    await shot('72-eway-form');
    // Closing with something typed asks first.
    await dialog().getByLabel('Vehicle number').fill('tn 10 ab 1234');
    await page.keyboard.press('Escape');
    await dialog().getByText('Close without saving?').waitFor();
    await button('Keep editing').click();
    await dialog().getByLabel('Distance in km').fill('160');
    await dialog().getByLabel("Transporter's name").fill('Example Roadways');
    await dialog().getByText('Ready. Every field the portal checks is filled in.').waitFor();
    assert.equal(await dialog().getByLabel('Vehicle number').inputValue(), 'TN10AB1234');
    await shot('73-eway-ready');
    await button('Make the file').click();
    await toast('File saved: EWB_SPS-26-27-75_');
    await dialog().getByText('Generate Bulk').waitFor();
    await shot('74-eway-upload', 900);
    const dir = path.join(docs, 'FY 2026-27', 'e-Way bills');
    const [name] = fs.readdirSync(dir);
    const file = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    const b = file.billLists[0];
    assert.deepEqual([file.version, b.docNo, b.vehicleNo, b.toPincode, b.transDistance, b.transType, b.cgstValue, b.totInvValue], ['1.1.1026', 'SPS/26-27/75', 'TN10AB1234', 605001, 160, 2, 8100, 106200]);
    await opened();
    await button('Open the portal').click();
    await button('Show the file').click();
    await page.waitForTimeout(250);
    assert.deepEqual(await opened(), ['https://ewaybillgst.gov.in/', path.join(dir, name)]);
    // Left for later, it stays on the list.
    await button('I will do it later').click();
    await card.getByText('Not uploaded yet').waitFor();
  });

  await step('e-Way bill: the number from the portal is checked, kept and printed', async () => {
    const card = page.locator('.eway-card');
    await button('Upload and enter the number').click();
    await dialog().getByLabel('e-Way bill number').fill('1234 5678');
    await button('Save the number').click();
    await mistake('This one has 8', 'e-Way bill number');
    const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    assert.deepEqual([await dialog().getByLabel('Made on').inputValue(), await dialog().getByLabel('Valid until').inputValue()], [day(0), day(1)]);
    await dialog().getByLabel('e-Way bill number').fill('1234 5678 9012');
    await page.keyboard.press('Control+s');
    await toast('e-Way bill 1234 5678 9012 saved');
    await card.locator('.eway-no', { hasText: '1234 5678 9012' }).waitFor();
    const paper = page.frameLocator('.preview iframe[aria-hidden=false]');
    await paper.getByText('e-Way Bill No.').waitFor();
    await paper.getByText('1234 5678 9012').waitFor();
    await shot('75-eway-done', 900);
    // Cancelled on the portal: cleared here, after asking.
    await button('Cancelled on the portal').click();
    await button('Yes, it was cancelled').click();
    await toast('e-Way bill cleared');
    await card.getByText('To do').waitFor();
    // Deleting it mentions an e-Way bill only when there is one.
    const askDelete = async (times) => {
      await menu('More', 'Delete');
      await dialog().getByText('This removes it from your accounts').waitFor();
      assert.equal(await dialog().getByText('It has e-Way bill 1234 5678 9012.').count(), times);
      await dialog().getByRole('button', { name: 'Keep it' }).click();
      await dialog().waitFor({ state: 'detached' });
    };
    await askDelete(0);
    await button('I already have the number').click();
    await dialog().getByLabel('e-Way bill number').fill('123456789012');
    await button('Save the number').click();
    await toast('e-Way bill 1234 5678 9012 saved');
    await card.locator('.eway-no').waitFor();
    await askDelete(1);
  });

  await step('e-Way bills: reminders, several in one file, and not needed', async () => {
    await goto('#/');
    // Invoice 76 goes to Maharashtra. Invoice 77 is 53,100 inside the state, which needs none.
    const reminder = page.getByText('SPS/26-27/76 for Kaveri Hospitals: goods worth ₹2,02,960 need an e-Way bill before they leave.');
    await reminder.waitFor();
    await shot('76-eway-dashboard');
    await goto('#/list/invoice');
    for (const n of ['SPS/26-27/75', 'SPS/26-27/76', 'SPS/26-27/77']) await page.locator('tr', { hasText: n }).getByRole('checkbox').check();
    await button('e-Way bill file').click();
    await dialog().getByText('Not in the file').or(dialog().getByText('Nothing could be put in a file yet')).waitFor();
    await dialog().getByText('It already has e-Way bill 1234 5678 9012.').waitFor();
    await shot('77-eway-bulk');
    await dialog().locator('li', { hasText: 'SPS/26-27/77' }).getByRole('button', { name: 'Open' }).click();
    const card = page.locator('.eway-card');
    await card.getByText('moving inside Tamil Nadu. Up to ₹1,00,000, an e-Way bill is usually not needed.').waitFor();
    await card.getByRole('button', { name: 'Make one anyway' }).waitFor();
    await goto('#/list/invoice');
    await openInvoice('SPS/26-27/76');
    await page.waitForSelector('.view-page');
    await button('Make the e-Way bill file').click();
    await dialog().getByText('Goods go to: enter the PIN code.').waitFor();
    await dialog().getByRole('textbox', { name: /^Address/ }).fill('Station Road');
    await dialog().getByLabel('City or town').fill('Pune');
    await dialog().getByLabel('PIN code').fill('411001');
    await page.getByRole('button', { name: 'Rail', exact: true }).click();
    await dialog().getByLabel('RR number').fill('12345');
    await dialog().getByText('must start with P (parcel)').waitFor();
    await dialog().getByRole('button', { name: 'Road', exact: true }).click();
    await dialog().getByLabel("Transporter's name").fill('Example Roadways');
    await dialog().getByLabel("Transporter's ID").fill('27aapfu0939f1zv');
    await dialog().getByLabel('RR number').waitFor({ state: 'detached' });
    await dialog().getByLabel('LR date').waitFor();
    await dialog().getByLabel('LR number').fill('');
    await dialog().getByText('Ready. Every field').waitFor();
    await button('Save for later').click();
    await toast('e-Way bill details saved');
    await button('Not needed for this one').click();
    await dialog().getByLabel('Reason').fill('The customer collected it');
    await button('Mark as not needed').click();
    await toast('Marked as not needed');
    await card.getByText('Marked as not needed: The customer collected it').waitFor();
    await goto('#/report/eway-bills?from=2026-04-01&to=2027-03-31');
    const table = await page.locator('table').first().innerText();
    assert.match(table, /SPS\/26-27\/75[\s\S]*Done[\s\S]*1234 5678 9012/);
    assert.match(table, /SPS\/26-27\/76[\s\S]*Not needed: The customer collected it/);
    assert.doesNotMatch(table, /SPS\/26-27\/77/);
    await shot('78-eway-report');
    await goto('#/');
    await page.waitForSelector('.stats.main');
    assert.equal(await reminder.count(), 0);
  });

  await step('e-Way bill for a delivery challan asks why the goods are moving', async () => {
    await goto('#/new/challan');
    await pick(page.getByPlaceholder("Type the customer's name"), 'example b');
    await pick(page.getByLabel('Item 1'), '6kva');
    await page.getByLabel('Quantity').first().fill('3');
    await page.keyboard.press('Control+s');
    await toast('Delivery challan DC/26-27/1 saved');
    await page.locator('.eway-card').getByRole('button', { name: 'Make the e-Way bill file' }).click();
    await dialog().getByLabel('Vehicle number').fill('TN10AB1234');
    await button('Make the file').click();
    await mistake('for example: standby unit', 'Say why');
    await dialog().getByLabel('Say why').fill('Standby unit');
    await shot('79-eway-challan');
    await dialog().getByLabel('They leave from another address').check();
    await dialog().getByLabel('PIN code').first().fill('600058');
    await button('Make the file').click();
    await toast('File saved: EWB_DC-26-27-1_');
    const dir = path.join(docs, 'FY 2026-27', 'e-Way bills');
    const b = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir).find((f) => f.includes('DC-26-27-1'))), 'utf8')).billLists[0];
    assert.deepEqual([b.docType, b.subSupplyType, b.subSupplyDesc, b.transType, b.fromPincode, b.cgstValue, b.totInvValue], ['CHL', 8, 'Standby unit', 3, 600058, 0, 135000]);
    await button('I will do it later').click();
    await page.locator('.eway-card').getByText('Not uploaded yet').waitFor();
    // The goods were edited after the file was made, so it must be made again.
    await page.keyboard.press('Control+e');
    await page.getByLabel('Quantity').first().fill('2');
    await page.keyboard.press('Control+s');
    await toast('Delivery challan DC/26-27/1 saved');
    await page.locator('.eway-card').getByText('was changed after the file was made').waitFor();
    await shot('80-eway-stale');
  });

  await step('stamp: the paper is removed and it prints on the invoice', async () => {
    await goto('#/settings/signature');
    // A grey, uneven sheet with a blue stamp and grey print showing through.
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 400; c.height = 240;
      const x = c.getContext('2d');
      const g = x.createLinearGradient(0, 0, 400, 240);
      g.addColorStop(0, '#f2f2f0'); g.addColorStop(1, '#d9d9d6');
      x.fillStyle = g; x.fillRect(0, 0, 400, 240);
      x.fillStyle = '#b9b9b7'; x.font = '20px Georgia'; x.fillText('text from the other side', 170, 40);
      x.strokeStyle = '#2a2fa0'; x.lineWidth = 6; x.beginPath(); x.arc(150, 130, 70, 0, 7); x.stroke();
      x.fillStyle = '#2a2fa0'; x.font = 'bold 22px Arial'; x.fillText('STATIC', 112, 138);
      return c.toDataURL('image/png').split(',')[1];
    });
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('Choose a picture').first().click()]);
    await chooser.setFiles({ name: 'stamp.png', mimeType: 'image/png', buffer: Buffer.from(process.env.STAMP ? fs.readFileSync(process.env.STAMP) : Buffer.from(png, 'base64')) });
    await dialog().getByAltText('The cleaned picture').waitFor();
    await shot('48-stamp', 900);
    const clear = await page.evaluate(async () => {
      const img = document.querySelector('.ink-box.paper img');
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0);
      const p = x.getImageData(0, 0, c.width, c.height).data;
      let transparent = 0; let blue = 0; let grey = 0;
      for (let i = 0; i < p.length; i += 4) {
        if (p[i + 3] < 20) transparent++;
        else if (p[i + 3] > 120 && p[i + 2] > p[i] + 40) blue++;
        else if (p[i + 3] > 120 && Math.abs(p[i + 2] - p[i]) < 15) grey++;
      }
      const all = p.length / 4;
      return { transparent: transparent / all, blue: blue / all, grey: grey / all };
    });
    console.log(`     stamp: ${(clear.transparent * 100).toFixed(0)}% clear, ${(clear.blue * 100).toFixed(1)}% ink, ${(clear.grey * 100).toFixed(2)}% grey left`);
    assert.ok(clear.transparent > 0.5 && clear.blue > 0.03 && clear.grey < 0.005, JSON.stringify(clear));
    await button('Use this picture').click();
    await toast('Stamp saved');
    await goto('#/list/invoice');
    await openInvoice('SPS/26-27/75');
    await page.frameLocator('.preview iframe[aria-hidden=false]').locator('img.stamp').waitFor();
    await shot('49-invoice-with-stamp', 1200);
    await page.locator('.page').first().evaluate((e) => e.scrollTo(0, 9999));
    await shot('49b-invoice-stamp-bottom', 300);
  });

  await step('templates: a copy with its own company name and colour', async () => {
    await goto('#/templates');
    await page.getByRole('tab', { name: 'Modern' }).click();
    await button('Make a copy').click();
    await page.getByLabel('Template name').fill('Branch office');
    await page.getByLabel('Company name on this template').fill('SPS Salem Branch');
    await page.getByRole('radio', { name: '#0b6e6e' }).click();
    await page.frameLocator('.preview iframe[aria-hidden=false]').locator('.cname', { hasText: 'SPS Salem Branch' }).waitFor();
    await shot('50-template', 900);
    await page.keyboard.press('Control+s');
    await toast('Template "Branch office" saved');
    await goto('#/list/invoice');
    await openInvoice('SPS/26-27/75');
    await page.getByLabel('Template').selectOption({ label: 'Branch office template' });
    await page.frameLocator('.preview iframe[aria-hidden=false]').locator('.cname', { hasText: 'SPS Salem Branch' }).waitFor();
  });

  await step('reference boxes can be added, renamed and deleted from the invoice', async () => {
    await goto('#/new/invoice');
    await button('Edit these boxes').click();
    await button('Add a box').click();
    await dialog().getByPlaceholder('For example: Vehicle No.').last().fill('Site Engineer');
    await dialog().getByRole('button', { name: 'Delete Other Reference(s)' }).click();
    await shot('51-boxes');
    await button('Save boxes').click();
    await toast('Reference boxes saved');
    await page.getByLabel('Site Engineer').waitFor();
    assert.equal(await page.getByLabel('Other Reference(s)').count(), 0);
    await goto('#/settings/numbers');
    await page.waitForFunction(() => !document.querySelector('.editor') || document.querySelector('[data-dialog]'));
    if (await page.locator('[data-dialog]').count()) await dialog().getByRole('button', { name: 'Leave without saving' }).click();
  });

  await step('the next invoice number can be changed, but never reused', async () => {
    await goto('#/settings/numbers');
    const next = page.getByLabel('Next number for Invoices');
    await next.fill('50');
    await page.locator('.series-row', { has: next }).getByRole('button', { name: 'Save' }).click();
    await page.getByText('must be at least 78').waitFor();
    await next.fill('101');
    await shot('52-numbers');
    await page.locator('.series-row', { has: next }).getByRole('button', { name: 'Save' }).click();
    await toast('The next invoice will be SPS/26-27/101');
    await goto('#/new/invoice');
    await page.waitForFunction(() => document.querySelector('.doc-facts input')?.value === 'SPS/26-27/101');
  });

  await step('Excel import checks first, then imports', async () => {
    await goto('#/settings/import');
    await button('Save the blank sheet').click();
    await toast('Excel file saved: Import sheet.xlsx');
    const file = path.join(docs, 'Import sheet.xlsx');
    const fill = async (rows) => {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(file);
      for (const r of rows) wb.getWorksheet('Sales').addRow(r);
      const target = path.join(base, `filled-${rows.length}.xlsx`);
      await wb.xlsx.writeFile(target);
      return target;
    };
    const good = [['SPS/26-27/1', '05-04-2026', 'Old Customer', '', 'Tamil Nadu', 'UPS', '8504', 1, 'nos', 10000, 0, 18, 11800, '10-04-2026', 'Example Bank']];
    await choose(await fill([...good, ['SPS/26-27/2', '99-99-2026', 'Old Customer', '', '', 'UPS', '8504', 1, 'nos', 10000, 0, 18]]));
    await button('Choose and check').click();
    await page.getByText('1 row needs fixing').waitFor();
    await page.getByText('is not a valid date').waitFor();
    await shot('53-import-errors');
    await choose(await fill(good));
    await button('Choose and check').click();
    await page.getByText('No mistakes found').waitFor();
    await button('Import now').click();
    await toast('Imported 1 invoice, 1 customer');
    await goto('#/list/invoice');
    assert.match(await page.locator('table').innerText(), /SPS\/26-27\/1\b[\s\S]*11,800\.00/);
  });

  await step('search finds anything', async () => {
    await page.keyboard.press('Control+k');
    await page.getByPlaceholder('Search invoices, customers').fill('kaveri');
    await page.locator('.palette-hit', { hasText: 'Invoice SPS/26-27/76' }).waitFor();
    await shot('54-search');
    await page.getByPlaceholder('Search invoices, customers').fill('balance sheet');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Balance Sheet');
    const total = await page.locator('.k-total').innerText();
    const [left, right] = [...total.matchAll(/[\d,]+\.\d\d/g)].map((m) => m[0]);
    assert.equal(left, right, 'the balance sheet balances');
    await button('PDF', true).click();
    await toast('PDF saved: Balance Sheet');
  });

  await step('the auditor pack is made with everything inside', async () => {
    await goto('#/auditor');
    await page.getByLabel('Period').selectOption('this_fy');
    await page.getByText('Check before sending').waitFor();
    // The year is not over, so the pack stops at today instead of claiming to cover it all.
    await button(/^Make the pack for 01-04-2026 to /).click();
    await page.getByText(/The pack for 01-04-2026 to .* is ready/).waitFor({ timeout: 90_000 });
    await shot('55-pack');
    const packs = path.join(docs, 'Auditor Packs');
    const folder = fs.readdirSync(packs).find((f) => !f.endsWith('.zip'));
    const inside = fs.readdirSync(path.join(packs, folder));
    for (const f of ['0 Read me first.pdf', '1 Books of account.xlsx', '2 GSTR-1.xlsx', '4 Financial statements.pdf', 'Invoices', 'Credit notes', 'Attached bills', 'Tally import']) assert.ok(inside.includes(f), f);
    assert.equal(fs.readdirSync(path.join(packs, folder, 'Invoices')).length, 4);
    await opened();
    await button('Email it to the auditor').click();
    await toast('The ZIP file is copied');
    assert.ok((await opened()).some((x) => x.startsWith('mailto:')));
    if (shots) fs.cpSync(path.join(packs, folder), path.join(shots, 'pack'), { recursive: true });
  });

  await step('locked books cannot be changed', async () => {
    await goto('#/settings/accounting');
    await page.getByLabel('Lock up to').fill('2026-10-31');
    await button('Lock', true).click();
    await dialog().getByRole('button', { name: 'Lock the books' }).click();
    await toast('Books locked up to 31-10-2026');
    await goto('#/list/invoice');
    await openInvoice('SPS/26-27/75');
    await page.getByText('so this invoice cannot be changed').waitFor();
    assert.equal(await button('Edit').first().isDisabled(), true);
    await goto('#/settings/accounting');
    await button('Remove the lock').click();
    await dialog().getByRole('button', { name: 'Remove the lock' }).click();
    await toast('Lock removed');
  });

  await step('backup, delete an invoice, then restore it', async () => {
    await goto('#/settings/backup');
    await button('Back up now').click();
    await toast('Backup made');
    await button('Save a full backup').click();
    await toast('Full backup saved');
    await shot('56-backup');
    const backups = path.join(docs, 'Backups');
    const zip = path.join(backups, fs.readdirSync(backups).find((f) => f.endsWith('.zip')));
    fs.copyFileSync(zip, moved);

    await goto('#/list/invoice');
    await openInvoice('SPS/26-27/77');
    await page.waitForSelector('.view-page');
    await menu('More', 'Delete');
    await dialog().getByRole('button', { name: 'Delete for good' }).click();
    await toast('SPS/26-27/77 deleted');
    await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Invoices');
    assert.equal(await page.locator('table').getByText('SPS/26-27/77', { exact: true }).count(), 0);

    await goto('#/settings/backup');
    await choose(zip);
    await button('Restore from a file').click();
    assert.equal(await dialog().getByRole('button', { name: 'Restore', exact: true }).isDisabled(), true, 'needs the word typed');
    await dialog().getByLabel('Type RESTORE to continue').fill('restore');
    await dialog().getByRole('button', { name: 'Restore', exact: true }).click();
    await toast('Backup restored');
    await goto('#/list/invoice');
    await page.locator('table').getByText('SPS/26-27/77', { exact: true }).waitFor();
  });

  await step('a second company has its own books', async () => {
    await goto('#/settings/companies');
    await button('New company').click();
    await dialog().getByLabel('Company name').fill('Second Firm');
    await dialog().getByLabel('State').selectOption('29');
    await button('Create company').click();
    await toast('Second Firm is ready');
    await page.waitForFunction(() => document.querySelector('.company-name')?.textContent === 'Second Firm');
    assert.match(await page.locator('.stats.main').innerText(), /Turnover[\s\S]*₹0/);
    await goto('#/new/invoice');
    await page.waitForFunction(() => document.querySelector('.doc-facts input')?.value === 'SF/26-27/1');
    await goto('#/settings/companies');
    await page.locator('tr', { hasText: 'SAMPLE POWER SYSTEMS' }).getByRole('button', { name: 'Open' }).click();
    await page.waitForFunction(() => document.querySelector('.company-name')?.textContent === 'SAMPLE POWER SYSTEMS');
  });

  await step('dark theme, and everything is still there after a restart', async () => {
    await goto('#/settings/appearance');
    await page.getByText('Easier on the eyes at night').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await goto('#/');
    await shot('57-dark', 900);
    await app.close();
    await start();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await goto('#/list/invoice');
    assert.match(await page.locator('table').innerText(), /SPS\/26-27\/77/);
    await goto('#/report/edit-log');
    assert.match(await page.locator('table').innerText(), /Cancelled[\s\S]*Credit note CN\/26-27\/1/);
    const log = path.join(dataDir(), 'error.log');
    assert.equal(fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '', '', 'nothing was written to the error log');
  });

  await step('it fits a small laptop screen without sideways scrolling', async () => {
    await resize(1040, 640);
    for (const h of ['#/', '#/new/invoice', '#/list/invoice', '#/funds', '#/items', '#/templates', '#/settings/company', '#/settings/eway', '#/report/eway-bills', '#/auditor', '#/reports']) {
      await goto(h);
      await page.waitForTimeout(200);
      const wide = await page.evaluate(() => [document.body, ...document.querySelectorAll('.page')].some((e) => e.scrollWidth > e.clientWidth + 1));
      if (h === '#/new/invoice') await shot('58-small');
      assert.equal(wide, false, `${h} scrolls sideways`);
    }
  });

  await step('Windows shutting down: unsaved work can stop it, and the books close properly', async () => {
    await resize(1536, 816);
    const shutdownStopped = () => app.evaluate(({ BrowserWindow }) => {
      let stopped = false;
      BrowserWindow.getAllWindows()[0].emit('query-session-end', { preventDefault: () => { stopped = true; } });
      return stopped;
    });
    await goto('#/new/invoice');
    await page.getByLabel("Buyer's Ref.").fill('Half done');
    await page.waitForTimeout(300);
    assert.equal(await shutdownStopped(), true);
    await goto('#/');
    await dialog().getByRole('button', { name: 'Leave without saving' }).click();
    await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Dashboard');
    await page.waitForTimeout(300);
    assert.equal(await shutdownStopped(), false);
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].emit('session-end', {}); });
    const all = path.join(dataDir(), 'companies');
    for (const id of fs.readdirSync(all)) assert.equal(fs.existsSync(path.join(all, id, 'books.sqlite-wal')), false, `${id} is closed`);
  });

  await app.close();
  room = 'new computer';
  await start('.welcome h1');
  await step('moving to a new computer: a full backup becomes the first company there', async () => {
    const wrong = path.join(base, 'wrong file.zip');
    fs.writeFileSync(wrong, 'not a backup');
    await choose(wrong);
    await button('Choose a backup file').click();
    await toast('cannot be restored');
    assert.equal(await title(), 'Welcome');
    await choose(moved);
    await button('Choose a backup file').click();
    await toast('Your books are ready');
    await page.waitForFunction(() => document.querySelector('.company-name')?.textContent === 'SAMPLE POWER SYSTEMS');
    await goto('#/list/invoice');
    assert.match(await page.locator('table').innerText(), /SPS\/26-27\/77[\s\S]*SPS\/26-27\/75/);
  });

  await app.close();
  room = 'visitor';
  await start('.welcome h1');
  await step('just looking: the demo company opens, and a real one can be set up from it', async () => {
    await button('Open the demo company').click();
    await page.locator('.demo-bar').waitFor();
    await page.waitForFunction(() => document.querySelector('.company-name')?.textContent === 'DEMO POWER SYSTEMS');
    await page.locator('.toast').first().waitFor({ state: 'detached', timeout: 8000 });
    await shot('60-demo-dashboard', 900);
    await goto('#/list/invoice');
    await page.locator('table tbody tr').first().click();
    await page.waitForSelector('.view-page');
    await shot('61-demo-invoice', 1500);
    await page.locator('.demo-bar').getByRole('button', { name: 'Set up my company' }).click();
    await page.getByText('Your companies').waitFor();
  });

  console.log(`\nAll ${passed} app checks passed`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
  // What the window looked like, so that a failure that cannot be repeated can still be explained.
  const soon = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r('no answer'), 3000))]).catch((x) => x.message);
  console.error('room:', room, '| window messages:', JSON.stringify(problems.slice(-5)));
  console.error('page:', await soon(page.evaluate(() => `${location.href} ${document.visibilityState} ${document.body.innerText.slice(0, 160).replace(/\s+/g, ' ')}`)));
  console.error('drawing:', await soon(page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => r('yes')); setTimeout(() => r('no frames'), 1500); }))));
  console.error('main:', JSON.stringify(await soon(app.evaluate(({ BrowserWindow, powerMonitor }) => ({
    idle: powerMonitor.getSystemIdleState(60), windows: BrowserWindow.getAllWindows().map((w) => ({ url: w.webContents.getURL(), visible: w.isVisible(), crashed: w.webContents.isCrashed(), loading: w.webContents.isLoading() })),
  })))));
  const log = path.join(dataDir(), 'error.log');
  if (fs.existsSync(log)) console.error('error.log:', fs.readFileSync(log, 'utf8').slice(-600));
} finally {
  await app?.close().catch(() => undefined);
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
