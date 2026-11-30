# Static Power System Billing Software

GST billing and complete accounts for a UPS sales and service business, on Windows. It keeps its books on your own computer and works without the internet.

![The dashboard, showing made-up demo data](docs/dashboard.png)

## What it does

- **Invoices:** automatic date, number, file name, GST and amount in words. Six templates with your logo, company name, stamp and signature. Saves as PDF, Excel or picture.
- **Other documents:** quotations, proforma invoices, delivery challans, purchase orders, credit and debit notes.
- **Accounts:** purchases, money received and paid, expenses, transfers, journals, stock, customers and suppliers, in real double entry.
- **Dashboard:** billing each month, yearly turnover, gross and net profit, who owes you, cash and bank, GST to pay.
- **For the auditor:** Profit & Loss, Balance Sheet, Trial Balance, registers, ledgers, GSTR-1 and GSTR-3B working papers, Tally files, and one button that packs all of it into a ZIP.
- **Safety:** automatic backups, an edit log, locked periods, and files that are never overwritten.

![An invoice, showing made-up demo data](docs/invoice.png)

## Get it

**Installer:** download the `.msi` from [Releases](../../releases/latest) and open it. It does not have a paid signature yet, so Windows may show a SmartScreen notice. On computers where **Smart App Control** is on, Windows blocks it completely. Use the next option there.

**Without installing:** choose **Code > Download ZIP**, unpack it, and open `Start Billing Software.cmd`. The first time, it needs [Node.js](https://nodejs.org) (LTS) and the internet, and takes a few minutes.

Then read `User guide.html`. The installer and the local version use the same books.

## Your data

- Nothing is sent anywhere. There is no account, no tracking and no cloud.
- Books: `%APPDATA%\Static Power System Billing Software`. Exports and backups: `Documents\Static Power System Billing Software`.
- Moving to another computer: make a full backup in **Settings > Backup and restore**, then choose it on the Welcome page of the new one.

## For developers

Electron, React and TypeScript, with SQLite (`node:sqlite`). Node.js 20 or later.

| Command | What it does |
| --- | --- |
| `npm ci` | Installs everything |
| `npm start` | Builds and opens the app |
| `npm run typecheck` | Checks types |
| `npm test` | Unit and integration tests |
| `npm run test:app` | Uses the real app in temporary folders. Expected figures assume FY 2026-27. |
| `npm run dist` | Makes the MSI in `release/` |
| `npm run check-private` | Looks for private details. **Run it before every push: this repository is public.** |

`npm run test:app` reads these variables: `SHOTS` (folder for screenshots), `STAMP` (a stamp picture), `APP_DIR` (an app folder or `app.asar` to test), `APP_EXE` (a packaged program to test) and `OFFSCREEN` (keeps the window out of sight).

**Layout**

- `src/shared`: money, GST, numbering, words, reports and print layouts. No Electron code.
- `src/main`: database, services, exports, printing, backups and the single `api` channel. `start.ts` runs first.
- `src/preload`: the only bridge between the screens and the main process.
- `src/renderer`: the screens.
- `tests`: run on Electron's own Node, because the app uses `node:sqlite`. All test data is made up.

**Rules**

- Money is stored in whole paise.
- Never change a shipped entry in `src/main/schema.ts`; add a new one.
- `SPS_DATA_DIR` and `SPS_DOCS_DIR` move the books and the exports. Tests always set them, so they can never touch real books.
- `.gitignore` ignores everything that is not listed in it. Real invoices, stamps, backups and business details never belong here.

**Windows build.** GitHub Actions builds the MSI on a clean Windows machine, runs the whole app test on the packaged and on the installed program, and installs and removes it. A tag such as `v1.1.0` (the version in `package.json`) also publishes it under Releases. Notes:

- It is unsigned. A code-signing certificate is the proper fix for SmartScreen and Smart App Control.
- It is an MSI because electron-builder has to run an unsigned helper to make a Setup.exe, which Smart App Control blocks.
- WiX's consistency check needs administrator rights, so it is skipped without them (`-sw1105`). The GitHub build has them.
- Electron 39 is used because newer versions need Node.js 22.12 or later to install.

## Licence

Copyright © 2026 Static Power Systems. All rights reserved. The libraries it uses keep their own licences, which are included in every build.
