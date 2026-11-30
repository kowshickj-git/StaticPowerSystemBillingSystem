# Static Power System Billing Software

GST billing and complete accounts for a UPS sales and service business, on Windows. It keeps its books on your own computer and works without the internet.

![The dashboard, showing made-up demo data](docs/dashboard.png)

## What it does

- **Invoices:** automatic date, number, file name, GST and amount in words. Six templates with your logo, company name, stamp and signature. Saves as PDF, Excel or picture.
- **Other documents:** quotations, proforma invoices, delivery challans, purchase orders, credit and debit notes.
- **e-Way bills:** says when one is needed, makes the JSON file for the portal's Generate Bulk page, checks it against the rules the portal publishes, and prints the number on the invoice.
- **Accounts:** purchases, money received and paid, expenses, transfers, journals, stock, customers and suppliers, in real double entry.
- **Dashboard:** billing each month, yearly turnover, gross and net profit, who owes you, cash and bank, GST to pay.
- **For the auditor:** Profit & Loss, Balance Sheet, Trial Balance, registers, ledgers, GSTR-1 and GSTR-3B working papers, Tally files, and one button that packs all of it into a ZIP.
- **Safety:** automatic backups, an edit log, locked periods, and files that are never overwritten.

![An invoice, showing made-up demo data](docs/invoice.png)

## Get it

**On any Windows 10 or 11 computer (64-bit), from one ZIP file:**

1. Download `Static-Power-System-Billing-Software-<version>-Setup.zip` from [Releases](../../releases/latest). It has everything: the installer, the whole project ready to run, and the guide. You can send the same file to other computers by pen drive, Google Drive or WhatsApp.
2. Right-click the ZIP file > **Properties**. If there is an **Unblock** box, tick it and press **OK**.
3. Right-click the ZIP file > **Extract All**.
4. Open the new folder, double-click **Setup**, and press **Set up**.

The icon comes on the desktop and in the Start menu. Setting up needs no internet and no administrator password. The same file updates and repairs the software.

**No paid signature yet.** Windows may say that it does not know the maker. On computers where **Smart App Control** is on, Windows blocks the normal version. Setup says so there, and offers the **local version**: this project, run by the official Electron program. Windows allows that because it recognises Electron, not because it has checked this software, so it is set up only if the person agrees. Nothing is switched off.

**Other ways:** open the `.msi` from [Releases](../../releases/latest) directly, or choose **Code > Download ZIP**, unpack it, and open `Setup.cmd` (downloads the Setup ZIP) or `Start Billing Software.cmd` (builds it here; needs [Node.js](https://nodejs.org) LTS and the internet the first time).

Then read `User guide.html`. All versions use the same books.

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
| `npm run zip` | Makes the Setup ZIP in `release/`, after `npm run dist` |
| `npm run test:setup` | Uses the Setup window in temporary folders. `SETUP_DIR` is the unpacked ZIP. |
| `npm run check-private` | Looks for private details. **Run it before every push: this repository is public.** |

`npm run test:app` reads these variables: `SHOTS` (folder for screenshots), `STAMP` (a stamp picture), `APP_DIR` (an app folder or `app.asar` to test), `APP_EXE` (a packaged program to test), `APP_ELECTRON` (the Electron program to run `APP_DIR` with) and `OFFSCREEN` (keeps the window out of sight).

**Layout**

- `src/shared`: money, GST, numbering, words, reports and print layouts. No Electron code.
- `src/main`: database, services, exports, printing, backups and the single `api` channel. `start.ts` runs first.
- `src/preload`: the only bridge between the screens and the main process.
- `src/renderer`: the screens.
- `src/setup`: the Setup window. `files.ts` copies, checks, updates and removes; `windows.ts` talks to the registry and the Windows Installer; `setup.ts` decides.
- `tests`: run on Electron's own Node, because the app uses `node:sqlite`. All test data is made up.

**Rules**

- Money is stored in whole paise.
- Never change a shipped entry in `src/main/schema.ts`; add a new one.
- The e-Way bill format lives only in `src/shared/eway.ts`. It follows version 1.1.1026 of "E-Waybill Attributes, JSON Schema & Sample JSON" and the JSON Preparation Tool (Bulk Generation Tools, 23-11-2026). `tests/eway-schema.json` is the schema from that file, unchanged. It has not been tried on the live portal.
- `SPS_DATA_DIR` and `SPS_DOCS_DIR` move the books and the exports. Tests always set them, so they can never touch real books.
- `.gitignore` ignores everything that is not listed in it. Real invoices, stamps, backups and business details never belong here.

**Windows build.** GitHub Actions builds the MSI and the Setup ZIP on a clean Windows machine, and runs the whole app test on the packaged program, on the installed program and on the local version. It sets the software up from the ZIP, updates and removes it, also as a person without administrator rights. A tag such as `v1.2.0` (the version in `package.json`) also publishes both under Releases. Branches named `try/...` are built and tested without publishing. Notes:

- It is unsigned. A code-signing certificate is the proper fix for SmartScreen and Smart App Control.
- Setup uses the MSI wherever Windows allows it. Only if Windows blocks it, and the person agrees, it copies the local version to `%LOCALAPPDATA%\Programs`. It removes only the files it put there, and never the books.
- `Setup.cmd --silent` sets up without a window (`--local` chooses the local version). The exit codes are in `src/setup/types.ts`.
- It is an MSI because electron-builder has to run an unsigned helper to make a Setup.exe, which Smart App Control blocks.
- WiX's consistency check needs administrator rights, so it is skipped without them (`-sw1105`). The GitHub build has them.
- Electron 39 is used because newer versions need Node.js 22.12 or later to install.

## Licence

Copyright © 2026 Static Power Systems. All rights reserved. The libraries it uses keep their own licences, which are included in every build.
