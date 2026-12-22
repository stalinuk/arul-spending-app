# Arul Spending

A personal spending tracker that runs in the browser and installs on a phone like an app (PWA).
No server: data stays on your device. The app opens behind a sign-in screen.

## Features

- **Spending summary**: income, expense and balance for the selected period on a chalkboard-style board,
  with an income/expense ratio bar and income and spending by category or by main category (largest first; switch with
  **Category | Main Category**). Tap a row to see its transactions.
- **Time periods**: weekly, monthly, quarterly, yearly or all time. Tap the period button to change it,
  and use the arrows or swipe left/right to move between periods.
- **Transactions**: add, edit and delete income and expenses with amount, category, date, note and comments.
  Sort by date or amount, filter by main category and category, and export the current view to CSV.
- **Categories**: one list with emoji icons, shared by expenses and income. Each category can have a **default main
  category**: choosing the category for an expense fills it in (you can still change it). Add, rename, reorder (tap Edit, then drag ☰ or use ↑ ↓), sort A–Z and delete. Dropdowns show the same order.
- **Main Category, Shop and Pay Method**: extra dropdowns on expenses and income. Each list has its own page on the Categories tab
  to add, rename, reorder, sort and delete values. Without a default, choosing a category suggests the main category last used with it.
  Reports can group expenses by any of them, and CSV exports include them.
- **Transactions screen**: filter by **Main Category**, **Category**, or both. Opening a transaction shows a **Copy to next month** button that
  opens the same transaction dated one month later, to edit and save (or cancel). There are no accounts: the app tracks
  spending by category, main category, shop and pay method.
- **Note Rules** (Settings → Auto-fill): when a note contains a rule's text, ignoring capitals, the rule fills in
  category, main category, shop and pay method: as you type the note, and when moving an uploaded statement line.
  The longest matching text wins ("Costco Gas" over "Costco"). Rules have their own screen, and can be exported to
  Excel and imported from Excel or CSV (columns: Note contains, Category, Main Category, Shop, Pay Method).
  One rule can hold several texts separated by commas ("Moto, QT, Exxon, Costco Gas"); saving or importing such a
  rule combines the separate rules for those texts into it.
- **Comments**: a longer free-text field on both expenses and income (up to 1,000 characters). It shows under the transaction in the list with 💬, and is included in CSV/Excel export and import (Comments column).
- **Delete transactions** (Settings → Backups & Data): removes all transactions, or only those dated after a chosen
  date (that date and earlier stay), keeping categories, main categories, shops, pay methods, Note Rules, settings and
  uploaded lines. Each transaction has a **Delete with "Delete transactions"** Yes/No box (Yes by default); No (🔒)
  keeps it however you delete. **Erase all data** removes everything.
- **Compare** (Reports): two months or two years side by side, for expenses or income, by category, main category,
  shop or pay method, with a paired bar chart and the change (amount and %) for each row and the total.
- **Reports**: bar and pie charts by category (amounts or percentages) and a cash-flow chart of income vs expense over time,
  each with a table. Reports have their own Week / Month / Quarter / Year / All switch (remembered, separate from the
  Spending screen). The yearly cash-flow table lists every month with income, expense and net, plus totals and a monthly average.
  Open them with 📊, or turn your phone sideways on the summary.
- **Settings**: budget mode (monthly spending budgets per category, scaled to the period), carry over of previous balance,
  hide future transactions, colour themes (Classic, Ocean, Berry, Rainbow, Christmas, Snow, Winter, Summer, Fall), light/dark/auto mode, font size, currency symbol, transaction notes on/off, and chalk or standard summary font.
- **Uploaded (bank statements)**: upload a statement downloaded from your bank or card website (PDF, CSV, Excel, OFX or QFX). PDFs are read on your device with pdf.js; password-protected PDFs ask for the password, which is not saved. Scanned (picture) PDFs cannot be read. Lines uploaded before (moved or deleted) are found when the same statement is uploaded again: choose **Ignore** to skip them or **Upload again** to add them back. When moving a line, **−** / **+** beside the date change its year by one.
  Its transactions go to the **Uploaded** screen only. **Delete** removes one; **Move** opens it in the transaction form,
  pre-filled (category, shop and pay method are suggested from what you chose last time for the same merchant, and
  Walmart/Costco are recognised as shops), and **Move to Original Transactions** adds it to your transactions.
  Re-uploading an overlapping statement skips lines already uploaded, moved or deleted. Uploaded lines sync between devices.
- **Import from Excel or CSV**: Transactions → Import/Export adds expenses and income from a .xlsx or .csv file.
  A preview shows what will be added, rows with problems, duplicates already in the app (skipped by default) and new
  category/list values. **Download sample Excel** gives a template whose Category, Main Category, Shop and Pay Method
  columns are dropdowns filled from your own lists. The current view or everything can be exported to Excel or CSV.
- **GitHub Sync**: keeps the same data on all your devices through a secret Gist in your GitHub account,
  encrypted with your password. Changes merge record by record, so edits on two devices are both kept.
- **Backups**: download all data as JSON and restore it, export everything as CSV, load sample data, or erase everything.
- **Offline**: a service worker loads the latest version when online and falls back to a cached copy when offline.

## Run it

Needs Node.js 18 or later (no dependencies to install).

```sh
npm start       # serves the app at http://localhost:8080
npm test        # runs the unit tests for the calculation logic
```

Any static file host works too (GitHub Pages, Netlify, etc.): serve the repository root as-is.
To use it on a phone, open the hosted URL and choose **Add to Home Screen**.

## Project layout

| Path | What it is |
| --- | --- |
| `index.html` | App shell: screen container, tab bar, dialog |
| `css/styles.css` | All styles, with light and dark themes |
| `js/app.js` | State, storage (localStorage), screens, dialogs and events |
| `js/statement.js` | Bank statement reading (CSV/Excel/OFX), duplicate checks and Move suggestions |
| `js/pdftext.js` | Reads the text of a PDF with pdf.js (loaded only when a PDF is uploaded) |
| `js/pdfstatement.js` | Finds the transactions in a PDF statement: dates, amounts, columns, sections and running balances |
| `vendor/pdfjs/` | [pdf.js](https://github.com/mozilla/pdf.js) 6.5.438 legacy build, Apache-2.0 (see its LICENSE) |
| `js/xlsx.js` | Dependency-free .xlsx writer (with dropdowns) and reader |
| `js/importer.js` | Spreadsheet import (column matching, dates, duplicates) and sample/export workbooks |
| `js/sync.js` | GitHub Gist sync: connect, pull, merge, push |
| `js/merge.js` | Change stamping and record-level merging (pure) |
| `js/crypto.js` | Key derivation and AES-GCM encryption (pure) |
| `tests/sync.test.js` | Merge, encryption and two-device sync tests against a fake GitHub |
| `js/auth.js` | Sign-in screen logic and the stored credential hash |
| `js/logic.js` | Pure functions: periods, totals, carry over, cash flow, CSV, formatting |
| `tests/logic.test.js` | Unit tests for `logic.js` (`node:test`) |
| `sw.js`, `manifest.webmanifest`, `icons/` | PWA support |
| `scripts/serve.mjs` | Zero-dependency local dev server |

## Sign-in

The app asks for a username and password before it opens. Only a salted PBKDF2-SHA256 hash of the
credentials is stored, in `js/auth.js`; the password itself is not in the repository. "Keep me signed in"
remembers the device; **Settings → Sign out** forgets it.

This check runs in the browser, so it keeps casual visitors out but is not server-side protection:
someone who reads the public source can bypass it. Your data does not depend on it, because it never leaves your device.

To change the credentials, generate a new salt and hash, then replace `salt` and `hash` in `js/auth.js`:

```sh
U='new-user' P='new-password' node -e "const c=require('crypto');const s=c.randomBytes(16).toString('hex');console.log(s, c.pbkdf2Sync(process.env.U.trim().toLowerCase()+String.fromCharCode(10)+process.env.P,Buffer.from(s,'hex'),600000,32,'sha256').toString('hex'))"
```

## GitHub Sync

Each device keeps its own copy of the data in the browser. To see the same data everywhere, turn on
**Settings → GitHub Sync** on each device:

1. [Create a classic GitHub token](https://github.com/settings/tokens/new?scopes=gist&description=Arul%20Spending%20sync)
   with only the **gist** scope.
2. In the app, paste the token with your app username and password, then tap **Connect**.

How it works:

- **Storage**: the data lives in one file in a secret Gist named "Arul Spending sync data (encrypted)".
- **Encryption**: before upload it is encrypted with AES-GCM, using a key derived from your username and password
  (PBKDF2-SHA256, 600,000 rounds), so GitHub only stores ciphertext. The password is never stored or uploaded.
- **On each device**: the token and encryption key are saved in that browser only, and are not included in backups.
  Signing out or tapping **Disconnect** removes them.
- **When it syncs**: on opening the app, when you return to it, once a minute while it's open, and with **Sync now**.
  Changes wait for the next sync (at most a minute) and go together; changes still waiting are sent when you leave the app.
- **Merging**: each record carries a change time, and deletions are remembered for 180 days. When two devices change
  different things, both changes are kept. When they change the same record, the newer change wins.
- **Joining**: when a device joins and already has its own transactions, you choose whether to merge them in or replace them
  with the synced data. Lists with the same name are combined.

If you change the app password, data in the Gist can no longer be unlocked. To start again, disconnect sync on every device,
delete the Gist on GitHub, and reconnect.

## Data

Everything is saved in the browser's localStorage under `arul-spending:v1`. Clearing site data removes it,
so use **Settings → Download backup** regularly. A backup restored on another device replaces that device's data.
