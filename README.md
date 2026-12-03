# Arul Spending

A personal spending tracker that runs in the browser and installs on a phone like an app (PWA).
No server: data stays on your device. The app opens behind a sign-in screen.

## Features

- **Spending summary**: income, expense and balance for the selected period on a chalkboard-style board,
  with an income/expense ratio bar and spending by category (largest first). Tap a category to see its transactions.
- **Time periods**: weekly, monthly, quarterly, yearly or all time. Tap the period button to change it,
  and use the arrows or swipe left/right to move between periods.
- **Transactions**: add, edit and delete income and expenses with amount, category, date, account and note.
  Sort by date or amount, filter by account, and export the current view to CSV.
- **Categories**: separate expense and income lists with emoji icons. Add, rename, reorder, sort A–Z and delete.
- **Main Category, Shop and Pay Method**: extra dropdowns on expenses. Each list has its own page on the Categories tab
  to add, rename, reorder, sort and delete values. Choosing a category suggests the main category last used with it.
  Reports can group expenses by any of them, and CSV exports include them.
- **Reports**: bar and pie charts by category (amounts or percentages) and a cash-flow chart of income vs expense over time.
  Open them with 📊, or turn your phone sideways on the summary.
- **Settings**: budget mode (monthly budgets per expense category, scaled to the period), carry over of previous balance,
  hide future transactions, accounts, light/dark/auto theme, currency symbol, transaction notes on/off, and chalk or standard summary font.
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

## Data

Everything is saved in the browser's localStorage under `arul-spending:v1`. Clearing site data removes it,
so use **Settings → Download backup** regularly. A backup restored on another device replaces that device's data.
