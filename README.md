# Arul Spending

A personal spending tracker that runs in the browser and installs on a phone like an app (PWA).
No account, no server: data stays on your device.

## Features

- **Spending summary**: income, expense and balance for the selected period on a chalkboard-style board,
  with an income/expense ratio bar and spending by category (largest first). Tap a category to see its transactions.
- **Time periods**: weekly, monthly, quarterly, yearly or all time. Tap the period button to change it,
  and use the arrows or swipe left/right to move between periods.
- **Transactions**: add, edit and delete income and expenses with amount, category, date, account and note.
  Sort by date or amount, filter by account, and export the current view to CSV.
- **Categories**: separate expense and income lists with emoji icons. Add, rename, reorder, sort A–Z and delete.
- **Reports**: bar and pie charts by category (amounts or percentages) and a cash-flow chart of income vs expense over time.
  Open them with 📊, or turn your phone sideways on the summary.
- **Settings**: budget mode (monthly budgets per expense category, scaled to the period), carry over of previous balance,
  hide future transactions, accounts, light/dark/auto theme, currency symbol, transaction notes on/off, and chalk or standard summary font.
- **Backups**: download all data as JSON and restore it, export everything as CSV, load sample data, or erase everything.
- **Offline**: a service worker caches the app so it works without a connection once loaded.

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
| `js/logic.js` | Pure functions: periods, totals, carry over, cash flow, CSV, formatting |
| `tests/logic.test.js` | Unit tests for `logic.js` (`node:test`) |
| `sw.js`, `manifest.webmanifest`, `icons/` | PWA support |
| `scripts/serve.mjs` | Zero-dependency local dev server |

## Data

Everything is saved in the browser's localStorage under `arul-spending:v1`. Clearing site data removes it,
so use **Settings → Download backup** regularly. A backup restored on another device replaces that device's data.
