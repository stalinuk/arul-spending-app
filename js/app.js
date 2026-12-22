import * as L from './logic.js';
import { requireLogin, logout, verifyCredentials } from './auth.js';
import { canonical, mergeStates, remapDuplicates, stampChanges } from './merge.js';
import * as Sync from './sync.js';
import { buildXlsx, readXlsx } from './xlsx.js';
import { applyImport, NEW_ITEM_LABELS, parseCSV, planImport, workbookSheets } from './importer.js';
import { isOFX, parseOFX, payMethodFromName, possibleDuplicate, splitNewUploads, statementFromRows, suggestDraft } from './statement.js';
import { statementFromPdf } from './pdfstatement.js';
import { applyRuleImport, planRuleImport, quoteTexts, RULE_LIST_LABELS, rulesSheets } from './rules.js';
import { assetNames, assetSheets, createVault, filterAssets, formatINR, groupAssets, inBoth, keepVault, openEntries, sealEntry, totalBoth, unlockVault } from './vault.js';
import { PdfPasswordError, pdfTextItems } from './pdftext.js';

const STORE_KEY = 'arul-spending:v1';
const COLORS = ['#5b5bf0', '#e0474c', '#3ccf4e', '#e8711c', '#e6d81a', '#3f8f45', '#c31ac9',
  '#1ab7d6', '#ff8fb1', '#a0763f', '#8e8e93', '#6fd1a8'];
const ICONS = ['🛒', '🧺', '⛽', '🍽️', '☕', '🏠', '🏦', '💳', '📱', '🎓', '⚡', '🔥', '💧', '🚗', '🔧',
  '🛡️', '📈', '🎁', '💊', '✈️', '🎬', '👕', '🐾', '🧾', '💼', '💰', '🏷️', '🎉', '🧸', '📦', '🏋️', '💡',
  '🏪', '📂', '🏧', '🌐', '🏥', '🛍️', '🪙', '📮'];
const PERIOD_LABELS = { weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Quarterly', yearly: 'Yearly', all: 'All Time' };
// Extra expense dropdowns, each managed on its own page under the Categories tab.
const LISTS = {
  mainCategories: { one: 'Main Category', many: 'Main Categories', short: 'Main', field: 'mainCategoryId', icon: '📂' },
  shops: { one: 'Shop', many: 'Shops', short: 'Shop', field: 'shopId', icon: '🏪' },
  payMethods: { one: 'Pay Method', many: 'Pay Methods', short: 'Pay', field: 'payMethodId', icon: '💳' },
};
const LIST_KEYS = Object.keys(LISTS);
const THEME_LABELS = { auto: 'Auto', light: 'Light', dark: 'Dark' };
const COLOR_LABELS = { classic: '🟠 Classic', ocean: '🔵 Ocean', berry: '🟣 Berry', rainbow: '🌈 Rainbow',
  christmas: '🎄 Christmas', snow: '❄️ Snow', winter: '⛄ Winter', summer: '☀️ Summer', fall: '🍂 Fall' }; // colours: css/styles.css
const MULTI_THEMES = ['rainbow', 'christmas', 'snow', 'winter', 'summer', 'fall']; // every row in its own colour
const SIZE_LABELS = { small: 'Small', normal: 'Normal', large: 'Large', xlarge: 'Extra large' };
const FONT_LABELS = { chalk: 'Chalk', standard: 'Standard' };
const SORT_LABELS = {
  'date-desc': 'Newest first', 'date-asc': 'Oldest first', 'amount-desc': 'Largest first', 'amount-asc': 'Smallest first',
};

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

// ---------- State ----------

const DEFAULT_SETTINGS = {
  period: 'monthly',
  budgetMode: false,
  carryOver: false,
  hideFuture: false,
  theme: 'auto',
  colorTheme: 'classic',
  fontSize: 'normal',
  currency: '$',
  showNote: true,
  // What transaction rows show under the note, besides the date.
  rowCategory: true,
  rowMain: false,
  rowShop: true,
  rowPay: true,
  rowComments: false,
  summaryFont: 'chalk',
  spendingGroup: 'category', // Spending screen breakdown: 'category' or 'main' (Main Category)
  reportPeriod: null, // null = same as the Spending screen
};

function defaultState() {
  const cat = (name, icon) => ({ id: L.uid() + name.length, name, icon, budget: 0 });
  const item = ([name, icon], i) => ({ id: `${L.uid()}i${i}`, name, icon });
  return {
    version: 1,
    settings: { ...DEFAULT_SETTINGS },
    categories: [
      // One list, used by both expenses and income.
      cat('Shopping', '🛒'), cat('Groceries', '🧺'), cat('Fuel', '⛽'), cat('Eating Out', '🍽️'), cat('Mortgage', '🏠'),
      cat('Electricity', '⚡'), cat('Gas', '🔥'), cat('Internet & Mobile', '📱'), cat('Insurance', '🛡️'),
      cat('Car Service', '🔧'), cat('School', '🎓'), cat('Credit Card', '💳'), cat('Subscriptions', '🧾'),
      cat('Investments', '📈'), cat('General', '🏷️'), cat('Salary', '💼'), cat('Bonus', '🎁'), cat('Interest', '🏦'),
      cat('Other Income', '💰'),
    ],
    accounts: [], // no longer used; kept so older data and synced copies still load
    mainCategories: [['Housing', '🏠'], ['Utilities', '💡'], ['Transport', '🚗'], ['Food', '🍽️'], ['Education', '🎓'],
      ['Finance', '🏦'], ['Personal', '👕'], ['Other', '📦']].map(item),
    shops: [['Supermarket', '🛒'], ['Online', '🌐'], ['Petrol Station', '⛽'], ['Restaurant', '🍽️'], ['Local Store', '🏪'],
      ['Pharmacy', '💊']].map(item),
    payMethods: [['Cash', '💰'], ['Debit Card', '💳'], ['Credit Card', '💳'], ['Bank Transfer', '🏦'], ['Check', '🧾']].map(item),
    transactions: [],
    uploads: [], // statement lines waiting for review on the Uploaded screen
    rules: [], // Note rules: text in a note fills in category, main category, shop and pay method
    vault: [], // encrypted entries of the locked Assets screen (js/vault.js)
  };
}

function normalize(s) {
  const d = defaultState();
  return {
    version: 1,
    settings: { ...d.settings, ...(s?.settings || {}) },
    categories: Array.isArray(s?.categories) ? s.categories : d.categories,
    accounts: Array.isArray(s?.accounts) ? s.accounts : d.accounts,
    ...Object.fromEntries(LIST_KEYS.map((k) => [k, Array.isArray(s?.[k]) ? s[k] : d[k]])),
    transactions: Array.isArray(s?.transactions) ? s.transactions : [],
    uploads: Array.isArray(s?.uploads) ? s.uploads : [],
    rules: Array.isArray(s?.rules) ? s.rules : [],
    vault: Array.isArray(s?.vault) ? s.vault : [],
    meta: { settingsAt: 0, order: {}, ...(s?.meta || {}) },
    deleted: { ...(s?.deleted || {}) },
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? normalize(JSON.parse(raw)) : defaultState();
  } catch {
    return defaultState();
  }
}

let state = loadState();
let baseline = structuredClone(state); // last saved copy, used to work out what changed

function persist() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch {
    toast('Could not save: storage is full or blocked');
  }
  baseline = structuredClone(state);
}

/** Save a change made on this device: stamp what changed (for sync), store it, then sync. */
function save() {
  stampChanges(baseline, state);
  persist();
  Sync.schedule();
}

/** Bring in merged data from sync, keeping any change made here while the sync was running. */
function applySynced(incoming) {
  state = normalize(mergeStates(state, normalize(incoming)));
  persist();
  if (L.mergeSameNameCategories(state)) save();
  render();
  if (canonical(state) !== canonical(incoming)) Sync.schedule();
}

const ui = {
  tab: 'spending',
  offset: 0,
  sort: 'date-desc',
  mainCategoryId: null, // Transactions filter: null = all, '' = not set
  categoryId: null, // Transactions filter: null = all, '' = uncategorized
  search: '', // Transactions text search
  editCats: false,
  listView: 'categories',
  showIncome: false,
  showExpense: true,
  report: { mode: 'categories', type: 'expense', group: 'category', chart: 'bar', unit: '$', offset: 0 },
  compare: { unit: 'month', a: null, b: null }, // Reports → Compare: two months or two years
  reportAuto: false,
  assetView: 'list', // Assets: 'list', or the report by 'category' or 'main'
  assetFilter: { category: null, main: null, search: '' }, // null = all, '' = not set
};

const money = (n, opts) => L.formatMoney(n, state.settings.currency, opts);
const range = () => L.periodRange(state.settings.period, ui.offset);
const catById = (id) => state.categories.find((c) => c.id === id);
const itemById = (list, id) => state[list].find((x) => x.id === id);
const periodTxns = (extra = {}) => L.visibleTransactions(state.transactions, range(),
  { hideFuture: state.settings.hideFuture, ...extra });

// ---------- Rendering ----------

function render() {
  applyTheme();
  if (ui.tab === 'assets' && !assets) ui.tab = 'settings';
  if (ui.tab !== 'assets') lockAssets();
  const views = {
    spending: renderSpending,
    transactions: renderTransactions,
    categories: renderCategories,
    settings: renderSettings,
    reports: renderReports,
    uploaded: renderUploaded,
    rules: renderRules,
    assets: renderAssets,
  };
  // Keep typing in the search box when the screen is redrawn (e.g. after a sync).
  const active = ['tx-search', 'asset-search'].includes(document.activeElement?.id) ? document.activeElement : null;
  const caret = active ? [active.selectionStart, active.selectionEnd] : null;
  $('#screen').innerHTML = views[ui.tab]();
  const search = active && $(`#${active.id}`);
  if (search) { search.focus(); try { search.setSelectionRange(...caret); } catch { /* not supported */ } }
  const pending = state.uploads.filter((u) => u.status === 'pending').length;
  const badge = $('[data-tab=uploaded] .badge');
  badge.textContent = pending > 99 ? '99+' : String(pending);
  badge.hidden = !pending;
  document.querySelectorAll('.tab').forEach((b) => {
    const active = b.dataset.tab === ui.tab || (ui.tab === 'reports' && b.dataset.tab === 'spending')
      || ((ui.tab === 'rules' || ui.tab === 'assets') && b.dataset.tab === 'settings');
    b.classList.toggle('active', active);
    b.setAttribute('aria-current', active ? 'page' : 'false');
  });
}

function applyTheme() {
  const { theme, colorTheme, fontSize } = state.settings;
  const root = document.documentElement.dataset;
  const set = (key, value, usual) => { if (value === usual) delete root[key]; else root[key] = value; };
  set('theme', theme, 'auto');
  set('color', colorTheme, 'classic');
  set('multi', MULTI_THEMES.includes(colorTheme) ? '1' : '', '');
  set('size', fontSize, 'normal');
}

const periodButton = () => `<button class="period-btn" data-act="pick-period" title="Change time period">${esc(range().label)}</button>`;

const arrows = () => (state.settings.period === 'all' ? '<div class="arrows"></div>' : `
  <div class="arrows">
    <button class="arrow" data-act="prev" aria-label="Previous period">‹</button>
    <button class="arrow" data-act="next" aria-label="Next period">›</button>
  </div>`);

function renderSpending() {
  const s = state.settings;
  const sum = L.summarize(periodTxns(), state.categories);
  const total = Math.abs(sum.income) + Math.abs(sum.expense);
  const incomePct = total ? (Math.abs(sum.income) / total) * 100 : 50;
  const carry = s.carryOver ? L.carryOverBalance(state.transactions, range(), { hideFuture: s.hideFuture }) : 0;
  const withCarry = L.round2(sum.balance + carry);
  const factor = L.budgetFactor(s.period);
  const withBudget = s.budgetMode && factor != null;

  // Breakdown rows: by Category (with budgets), or by Main Category.
  const byMain = s.spendingGroup === 'main';
  const mainTotals = (type) => L.groupTotals(periodTxns().filter((t) => (t.type === 'income' ? 'income' : 'expense') === type),
    'mainCategoryId', state.mainCategories, 'No Main Category');
  const incomeRows = byMain ? mainTotals('income') : sum.incomeByCategory;
  let expense = byMain ? mainTotals('expense') : sum.expenseByCategory;
  let budgetLine = '';
  if (withBudget && !byMain) {
    const listed = new Set(expense.map((c) => c.id));
    const extra = state.categories
      .filter((c) => c.budget > 0 && !listed.has(c.id))
      .map((c) => ({ id: c.id, name: c.name, icon: c.icon, amount: 0 }));
    expense = [...expense, ...extra];
    const totalBudget = state.categories
      .reduce((n, c) => n + (Number(c.budget) || 0) * factor, 0);
    if (totalBudget > 0) {
      const left = totalBudget - sum.expense;
      budgetLine = `<div class="board-note">Budget ${money(totalBudget)} · ${left >= 0 ? `${money(left)} left` : `${money(-left)} over`}</div>`;
    }
  }

  const rows = (list, type) => list.map((c) => boardRow(c, type, withBudget && !byMain && type === 'expense' ? factor : 0, byMain)).join('');
  const groupSwitch = `<div class="board-group seg small" role="group" aria-label="Show totals by">
      <button class="${byMain ? '' : 'on'}" aria-pressed="${!byMain}" data-act="spend-group" data-v="category">Category</button>
      <button class="${byMain ? 'on' : ''}" aria-pressed="${byMain}" data-act="spend-group" data-v="main">Main Category</button>
    </div>`;

  return `
  <header class="bar">
    <button class="icon-btn" data-act="help" aria-label="Help">?</button>
    ${periodButton()}
    <button class="icon-btn" data-act="reports" aria-label="Reports" title="Reports">📊</button>
  </header>
  <section class="board ${s.summaryFont === 'chalk' ? 'font-chalk' : ''}" data-swipe>
    ${arrows()}
    <div class="ratio" role="img" aria-label="Income ${Math.round(incomePct)} percent of the total">
      <span class="ratio-in" style="width:${incomePct}%"></span><span class="ratio-out"></span>
    </div>
    ${total ? groupSwitch : ''}
    <button class="board-row big" data-act="toggle-income" aria-expanded="${ui.showIncome}">
      <span>Income ${incomeRows.length ? `<small>${ui.showIncome ? '▾' : '▸'}</small>` : ''}</span>
      <span class="chalk-green">${money(sum.income)}</span>
    </button>
    ${ui.showIncome ? rows(incomeRows, 'income') : ''}
    <button class="board-row big" data-act="toggle-expense" aria-expanded="${ui.showExpense}">
      <span>Expense ${expense.length ? `<small>${ui.showExpense ? '▾' : '▸'}</small>` : ''}</span>
      <span class="chalk-red">${money(sum.expense)}</span>
    </button>
    ${budgetLine}
    ${ui.showExpense ? rows(expense, 'expense') : ''}
    ${!total ? '<div class="board-note">Nothing recorded in this period yet.</div>' : ''}
    ${s.carryOver && range().start ? `<div class="board-row"><span>Carried over</span><span>${money(carry, { sign: true })}</span></div>` : ''}
    <hr class="dashed">
    <div class="board-row big"><span>Balance</span><span class="chalk-blue">${money(sum.balance, { sign: true })}</span></div>
    ${s.carryOver && range().start ? `<div class="board-row"><span>With carried over</span><span>${money(withCarry, { sign: true })}</span></div>` : ''}
    <div class="board-actions">
      <button class="chalk-btn" data-act="add-tx" data-type="expense">+ Expense</button>
      <button class="chalk-btn" data-act="add-tx" data-type="income">+ Income</button>
    </div>
    <p class="board-hint">** Turn your phone sideways or tap 📊 for reports **</p>
  </section>`;
}

function boardRow(c, type, factor, main = false) {
  const cat = main ? null : catById(c.id);
  const budget = factor && cat?.budget ? cat.budget * factor : 0;
  let extra = '';
  if (budget) {
    const over = c.amount > budget;
    extra = `<span class="budget"><span class="${over ? 'over' : ''}" style="width:${Math.max(0, Math.min(100, (c.amount / budget) * 100))}%"></span></span>
      <span class="budget-text">of ${money(budget)} · ${over ? `${money(c.amount - budget)} over` : `${money(budget - c.amount)} left`}</span>`;
  }
  return `<button class="board-row sub" data-act="drill" data-id="${esc(c.id ?? '')}" data-type="${type}" ${main ? 'data-main="1"' : ''}>
    <span>${esc(c.name)}</span><span>${money(c.amount)}</span>${extra}</button>`;
}

/** The period's transactions, narrowed by the Main Category and Category filters (both may be set). */
function filteredTxns() {
  let txns = periodTxns();
  if (ui.mainCategoryId !== null) txns = txns.filter((t) => (t.mainCategoryId ?? '') === ui.mainCategoryId);
  if (ui.categoryId !== null) txns = txns.filter((t) => (t.categoryId ?? '') === ui.categoryId);
  if (ui.search.trim()) txns = txns.filter((t) => L.matchesSearch(ui.search, searchText(t)));
  return txns;
}

/** Everything a transaction can be found by: note, comments, bank text, list names, amount and date. */
function searchText(t) {
  const name = (k) => itemById(k, t[LISTS[k].field])?.name ?? '';
  const amt = Number(t.amount) || 0;
  return [t.note, t.comments, t.importedFrom, catById(t.categoryId)?.name ?? 'Uncategorized', name('mainCategories'), name('shops'), name('payMethods'),
    amt.toFixed(2), money(amt), t.date, L.formatDateLong(t.date), t.type].join(' ');
}

function filterSelects() {
  const opt = (v, label, on) => `<option value="${esc(v)}" ${on ? 'selected' : ''}>${esc(label)}</option>`;
  const cats = state.categories.map((c) => opt(c.id, `${c.icon} ${c.name}`, c.id === ui.categoryId)).join('');
  return `<div class="filter-row">
    <select class="filter-select" data-change="main-filter" aria-label="Filter by main category">
      ${opt('*', 'All main categories', ui.mainCategoryId === null)}
      ${state.mainCategories.map((m) => opt(m.id, `${m.icon ?? ''} ${m.name}`.trim(), m.id === ui.mainCategoryId)).join('')}
      ${opt('', 'No main category', ui.mainCategoryId === '')}
    </select>
    <select class="filter-select" data-change="cat-filter" aria-label="Filter by category">
      ${opt('*', 'All categories', ui.categoryId === null)}
      ${opt('', 'Uncategorized', ui.categoryId === '')}
      ${cats}
    </select>
  </div>`;
}

function renderTransactions() {
  const txns = filteredTxns();
  const sum = L.summarize(txns, state.categories);
  const filtered = ui.mainCategoryId !== null || ui.categoryId !== null || ui.search.trim() !== '';

  return `
  <header class="bar">
    <button class="link" data-act="sort">Sort</button>
    ${periodButton()}
    <button class="link plus" data-act="add-tx" data-type="expense" aria-label="Add transaction">+</button>
  </header>
  <div class="subbar" data-swipe>
    <span class="subbar-side">${filtered ? '<button class="link small" data-act="clear-filters">Clear filters</button>' : ''}</span>
    ${arrows()}
    <button class="link small subbar-side right" data-act="files">Import/Export</button>
  </div>
  ${filterSelects()}
  <div class="search-row"><input type="search" id="tx-search" class="search-input" placeholder="🔍 Search note, shop, amount…" aria-label="Search transactions"
    value="${esc(ui.search)}" autocomplete="off" enterkeyhint="search"></div>
  <div id="tx-results">${txResults(txns, sum, filtered)}</div>`;
}

/** The count, totals and list under the filters (redrawn on their own while typing in the search box). */
function txResults(txns = filteredTxns(), sum = L.summarize(txns, state.categories), filtered = ui.mainCategoryId !== null || ui.categoryId !== null || ui.search.trim() !== '') {
  const list = L.sortTransactions(txns, ui.sort);
  return `<div class="tx-count" aria-live="polite">${txCount(txns)}</div>
  <div class="totals">
    <div class="totals-in">${money(sum.income)}</div>
    <div class="totals-out">${money(sum.expense)}</div>
  </div>
  <ul class="list">
    ${list.length ? list.map(txRow).join('') : `<li class="empty">${filtered ? `No transactions match ${ui.search.trim() ? 'this search' : 'these filters'} in this period.${state.settings.period !== 'all' ? ' To search every date, tap the period at the top and choose All.' : ''}` : 'No transactions in this period. Tap + to add one.'}</li>`}
  </ul>`;
}

/** "24 transactions · 6 income · 18 expenses" for the Transactions screen. */
function txCount(txns) {
  const n = txns.length;
  const inc = txns.filter((t) => t.type === 'income').length;
  const parts = [`<b>${n}</b> transaction${n === 1 ? '' : 's'}`];
  if (n) parts.push(`${inc} income`, `${n - inc} expense${n - inc === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

// Simple drawings for stores that get their own icon in transaction rows, by the store's name.
const SHOP_ICONS = {
  Walmart: `<svg class="shop-icon" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#0053e2"/><g fill="#ffc220">${
    [0, 60, 120, 180, 240, 300].map((a) => `<rect x="14.2" y="4.5" width="3.6" height="8.2" rx="1.8" transform="rotate(${a} 16 16)"/>`).join('')}</g></svg>`,
  Costco: `<svg class="shop-icon" viewBox="0 0 32 32"><rect x=".5" y=".5" width="31" height="31" rx="6.5" fill="#fff" stroke="#d5d5da"/><g stroke="#005daa" stroke-width="2.4"><path d="M3 12h9M3 16h8M3 20h7"/></g>
    <path d="M27 11.2A7.6 7.6 0 1 0 25.4 21.6" fill="none" stroke="#e31837" stroke-width="5"/></svg>`,
  Target: `<svg class="shop-icon" viewBox="0 0 32 32"><rect x=".5" y=".5" width="31" height="31" rx="6.5" fill="#fff" stroke="#d5d5da"/>
    <circle cx="16" cy="16" r="10.2" fill="none" stroke="#cc0000" stroke-width="4"/><circle cx="16" cy="16" r="4.2" fill="#cc0000"/></svg>`,
  Amazon: `<svg class="shop-icon" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#232f3e"/>
    <g fill="none" stroke-linecap="round"><circle cx="15" cy="13.4" r="4.4" stroke="#fff" stroke-width="3"/><path d="M20.4 8v9.4" stroke="#fff" stroke-width="3"/>
    <path d="M6.5 22.5c5.5 4.2 13 4.2 18 .4M25.6 26l.4-4-4-.2" stroke="#ff9900" stroke-width="2.2" stroke-linejoin="round"/></g></svg>`,
  'Fresh Thyme': `<svg class="shop-icon" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#4b8b2b"/>
    <path d="M16 28V8" stroke="#fff" stroke-width="2" stroke-linecap="round"/><g fill="#fff">${
    [[16, 7, 0], [11, 12, -50], [21, 12, 50], [10.6, 18.5, -50], [21.4, 18.5, 50]].map(([x, y, a]) => `<ellipse cx="${x}" cy="${y}" rx="2.5" ry="4.6" transform="rotate(${a} ${x} ${y})"/>`).join('')}</g></svg>`,
};
// Letters (spaces and punctuation left out) that a shop's name has to contain.
const SHOP_MATCH = [['walmart', 'Walmart'], ['costco', 'Costco'], ['target', 'Target'], ['amazon', 'Amazon'], ['amzn', 'Amazon'], ['freshthyme', 'Fresh Thyme']];

/** A transaction's icon: its shop's own (e.g. Costco, also for "Costco Gas"), otherwise its category's. */
function txIcon(t, cat) {
  const name = (itemById('shops', t.shopId)?.name ?? '').toLowerCase().replace(/[^a-z]/g, '');
  const shop = SHOP_MATCH.find(([text]) => name.includes(text));
  return shop ? SHOP_ICONS[shop[1]] : esc(cat?.icon ?? '🏷️');
}

function txRow(t) {
  const cat = catById(t.categoryId);
  const catName = cat?.name ?? 'Uncategorized';
  const s = state.settings;
  const showNote = s.showNote && t.note;
  // The note is the title (the category when there is no note); the date and the chosen fields go underneath.
  const details = [L.formatDateLong(t.date)];
  if (showNote && s.rowCategory) details.push(catName);
  [['mainCategories', 'rowMain'], ['shops', 'rowShop'], ['payMethods', 'rowPay']].forEach(([k, on]) => {
    const it = s[on] && itemById(k, t[LISTS[k].field]);
    if (it) details.push(it.name);
  });
  return `<li><button class="row" data-act="edit-tx" data-id="${esc(t.id)}">
    <span class="row-icon" aria-hidden="true">${txIcon(t, cat)}</span>
    <span class="row-main"><span class="row-title">${esc(showNote ? t.note : catName)}</span>
      <span class="row-sub">${t.keep ? '<span title="Kept by Delete transactions">🔒 </span>' : ''}${esc(details.join(' · '))}</span>
      ${t.comments && s.rowComments ? `<span class="row-comment">💬 ${esc(t.comments.replace(/\s+/g, ' '))}</span>` : ''}</span>
    <span class="row-amount ${t.type === 'income' ? 'pos' : 'neg'}">${money(t.amount)}</span>
    <span class="chev" aria-hidden="true">›</span>
  </button></li>`;
}

const listTabs = () => `<div class="subbar center"><div class="seg tabs4" role="tablist" aria-label="List to manage">
  ${[['categories', 'Category'], ...LIST_KEYS.map((k) => [k, LISTS[k].one])].map(([k, label]) => `<button role="tab"
    class="${ui.listView === k ? 'on' : ''}" aria-selected="${ui.listView === k}" data-act="list-view" data-v="${k}">${label}</button>`).join('')}
</div></div>`;

function renderList(key) {
  const cfg = LISTS[key];
  const items = state[key];
  const usage = (id) => state.transactions.filter((t) => t[cfg.field] === id).length;
  // A main category also lists the categories that have it as their default main category.
  const linked = (id) => (key === 'mainCategories' ? state.categories.filter((c) => c.mainCategoryId === id).map((c) => c.name) : []);
  const rows = items.map((it, i) => (ui.editCats ? `
    <li class="row edit-row" data-id="${esc(it.id)}">
      <button class="drag-handle" tabindex="-1" aria-label="Drag to move ${esc(it.name)}">☰</button>
      <span class="row-icon" aria-hidden="true">${esc(it.icon)}</span>
      <span class="row-main"><span class="row-title">${esc(it.name)}</span></span>
      <button class="mini" data-act="item-move" data-list="${key}" data-id="${esc(it.id)}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Move ${esc(it.name)} up">↑</button>
      <button class="mini" data-act="item-move" data-list="${key}" data-id="${esc(it.id)}" data-dir="1" ${i === items.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(it.name)} down">↓</button>
      <button class="mini danger" data-act="item-delete" data-list="${key}" data-id="${esc(it.id)}" aria-label="Delete ${esc(it.name)}">✕</button>
    </li>` : `
    <li><button class="row" data-act="edit-item" data-list="${key}" data-id="${esc(it.id)}">
      <span class="row-icon" aria-hidden="true">${esc(it.icon)}</span>
      <span class="row-main"><span class="row-title">${esc(it.name)}</span>
        <span class="row-sub">${usage(it.id)} transaction${usage(it.id) === 1 ? '' : 's'}</span>
        ${linked(it.id).length ? `<span class="row-sub">Categories: ${esc(linked(it.id).join(', '))}</span>` : ''}</span>
      <span class="chev" aria-hidden="true">›</span>
    </button></li>`)).join('');
  return `
  <header class="bar">
    <button class="link" data-act="toggle-edit-cats">${ui.editCats ? 'Done' : 'Edit'}</button>
    <h1 class="title">${cfg.many}</h1>
    <span class="bar-right">
      <button class="link" data-act="sort-items" data-list="${key}">Sort</button>
      <button class="link plus" data-act="add-item" data-list="${key}" aria-label="Add ${cfg.one}">+</button>
    </span>
  </header>
  ${listTabs()}
  ${ui.editCats && items.length > 1 ? '<p class="list-note">Drag ☰ or use ↑ ↓ to change the order. Dropdowns show this order.</p>' : ''}
  <ul class="list" ${ui.editCats ? `data-reorder="${key}"` : ''}>${rows || `<li class="empty">No ${cfg.many.toLowerCase()} yet. Tap + to add one.</li>`}</ul>`;
}

function catSub(c, budgets) {
  const used = state.transactions.filter((t) => t.categoryId === c.id).length;
  const parts = [`${used} transaction${used === 1 ? '' : 's'}`];
  const main = itemById('mainCategories', c.mainCategoryId);
  if (main) parts.push(`Main category: ${main.name}`);
  if (budgets && c.budget) parts.push(`Budget ${money(c.budget)} / month`);
  return `<span class="row-sub">${esc(parts.join(' · '))}</span>`;
}

function renderCategories() {
  if (ui.listView !== 'categories') return renderList(ui.listView);
  const cats = state.categories;
  const budgets = state.settings.budgetMode;
  const items = cats.map((c, i) => (ui.editCats ? `
    <li class="row edit-row" data-id="${esc(c.id)}">
      <button class="drag-handle" tabindex="-1" aria-label="Drag to move ${esc(c.name)}">☰</button>
      <span class="row-icon" aria-hidden="true">${esc(c.icon)}</span>
      <span class="row-main"><span class="row-title">${esc(c.name)}</span></span>
      <button class="mini" data-act="cat-move" data-id="${esc(c.id)}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Move ${esc(c.name)} up">↑</button>
      <button class="mini" data-act="cat-move" data-id="${esc(c.id)}" data-dir="1" ${i === cats.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(c.name)} down">↓</button>
      <button class="mini danger" data-act="cat-delete" data-id="${esc(c.id)}" aria-label="Delete ${esc(c.name)}">✕</button>
    </li>` : `
    <li><button class="row" data-act="edit-cat" data-id="${esc(c.id)}">
      <span class="row-icon" aria-hidden="true">${esc(c.icon)}</span>
      <span class="row-main"><span class="row-title">${esc(c.name)}</span>
        ${catSub(c, budgets)}</span>
      <span class="chev" aria-hidden="true">›</span>
    </button></li>`)).join('');

  return `
  <header class="bar">
    <button class="link" data-act="toggle-edit-cats">${ui.editCats ? 'Done' : 'Edit'}</button>
    <h1 class="title">Categories</h1>
    <span class="bar-right">
      <button class="link" data-act="sort-cats">Sort</button>
      <button class="link plus" data-act="add-cat" aria-label="Add category">+</button>
    </span>
  </header>
  ${listTabs()}
  <p class="list-note">${ui.editCats ? 'Drag ☰ or use ↑ ↓ to change the order. Dropdowns show this order.' : 'Categories are shared by expenses and income.'}</p>
  <ul class="list" ${ui.editCats ? 'data-reorder="categories"' : ''}>${items || '<li class="empty">No categories yet. Tap + to add one.</li>'}</ul>`;
}

function renderSettings() {
  const s = state.settings;
  const opt = (label, value, act) => `<button class="set-row" data-act="${act}"><span>${label}</span><span class="val">${esc(value)} ›</span></button>`;
  const sw = (label, key, hint = '') => `<label class="set-row"><span>${label}${hint ? `<small>${hint}</small>` : ''}</span>
    <input type="checkbox" class="switch" data-setting="${key}" ${s[key] ? 'checked' : ''}></label>`;
  return `
  <header class="bar">
    <span></span><h1 class="title">Settings</h1><span></span>
  </header>
  <div class="settings">
    <h2>Spending</h2>
    <div class="group">
      ${opt('Time Period', PERIOD_LABELS[s.period], 'pick-period')}
      ${sw('Budget Mode', 'budgetMode', 'Set monthly spending budgets on categories')}
      ${sw('Carry Over', 'carryOver', 'Add the previous periods’ balance')}
      ${sw('Hide Future Transactions', 'hideFuture')}
    </div>
    <h2>Auto-fill</h2>
    <div class="group">
      <button class="set-row" data-act="rules"><span>Note Rules<small>Text in a note fills in category, main category, shop and pay method</small></span><span class="val">${state.rules.length} ›</span></button>
    </div>
    <h2>User Interface</h2>
    <div class="group">
      ${opt('Theme', COLOR_LABELS[s.colorTheme] ?? COLOR_LABELS.classic, 'pick-color')}
      ${opt('Dark Mode', THEME_LABELS[s.theme], 'pick-theme')}
      ${opt('Font Size', SIZE_LABELS[s.fontSize] ?? SIZE_LABELS.normal, 'pick-size')}
      ${opt('Currency Symbol', s.currency, 'pick-currency')}
      ${sw('Show Transaction Note', 'showNote')}
      ${opt('Summary Font', FONT_LABELS[s.summaryFont], 'pick-font')}
    </div>
    <h2>Transaction rows</h2>
    <div class="group">
      ${sw('Show Category', 'rowCategory')}
      ${sw('Show Main Category', 'rowMain')}
      ${sw('Show Shop', 'rowShop')}
      ${sw('Show Pay Method', 'rowPay', 'Turn all four off to show only the note and date')}
      ${sw('Show Comments', 'rowComments')}
    </div>
    <h2>Backups &amp; Data</h2>
    <div class="group">
      <button class="set-row" data-act="backup"><span>Download backup (JSON)</span><span class="val">›</span></button>
      <button class="set-row" data-act="restore"><span>Restore from backup</span><span class="val">›</span></button>
      <button class="set-row" data-act="upload-stmt"><span>Upload bank statement<small>Goes to Uploaded for review</small></span><span class="val">›</span></button>
      <button class="set-row" data-act="import-tx"><span>Import transactions (Excel or CSV)<small>Adds straight to your transactions</small></span><span class="val">›</span></button>
      <button class="set-row" data-act="sample-xlsx"><span>Download sample Excel</span><span class="val">›</span></button>
      <button class="set-row" data-act="export-all-xlsx"><span>Export all transactions (Excel)</span><span class="val">›</span></button>
      <button class="set-row" data-act="export-all"><span>Export all transactions (CSV)</span><span class="val">›</span></button>
      <button class="set-row" data-act="sample"><span>Load sample data</span><span class="val">›</span></button>
      <button class="set-row danger" data-act="delete-tx"><span>Delete transactions<small>All, or only after a date. Keeps categories, lists, Note Rules and settings</small></span><span class="val">${state.transactions.length} ›</span></button>
      <button class="set-row danger" data-act="erase"><span>Erase all data</span><span class="val">›</span></button>
    </div>
    <h2>Sync</h2>
    <div class="group">
      <button class="set-row" data-act="sync"><span>GitHub Sync<small>Keep your data the same on all your devices</small></span><span class="val">${esc(syncLabel())} ›</span></button>
    </div>
    <h2>Security</h2>
    <div class="group">
      <button class="set-row" data-act="logout"><span>Sign out</span><span class="val">›</span></button>
    </div>
    <p class="footnote">${Sync.isEnabled()
    ? 'Your data is stored on this device and synced, encrypted with your password, to a secret Gist in your GitHub account.'
    : 'Your data is stored only on this device, in this browser. Turn on GitHub Sync to see it on your other devices, and download a backup now and then.'}</p>
  </div>`;
}

// ---------- Reports ----------

const REPORT_PERIODS = [['weekly', 'Week'], ['monthly', 'Month'], ['quarterly', 'Quarter'], ['yearly', 'Year'], ['all', 'All']];
const repPeriod = () => state.settings.reportPeriod ?? state.settings.period;
const repRange = () => L.periodRange(repPeriod(), ui.report.offset);

function openReports(auto = false) {
  // Start on the same period as the Spending screen when both use the same period type.
  ui.report.offset = repPeriod() === state.settings.period ? ui.offset : 0;
  ui.tab = 'reports';
  ui.reportAuto = auto;
  render();
}

function moneyTable(head, rows, foot) {
  const tr = (cells, tag = 'td') => `<tr>${cells.map((c, i) => `<${tag}${i ? ' class="num"' : ''}>${c}</${tag}>`).join('')}</tr>`;
  return `<div class="table-wrap"><table class="rep-table"><thead>${tr(head, 'th')}</thead><tbody>${rows.map((r) => tr(r)).join('')}</tbody>
    ${foot.length ? `<tfoot>${foot.map((r) => tr(r, 'th')).join('')}</tfoot>` : ''}</table></div>`;
}

/** Reports → Compare: two months or two years side by side, by category, main category, shop or pay method. */
function renderCompare() {
  const rep = ui.report;
  const cmp = ui.compare;
  const periods = L.comparePeriods(cmp.unit, state.transactions, new Date(), { hideFuture: state.settings.hideFuture });
  // Start with this month (or year) against the one before it.
  const now = L.compareKey(cmp.unit);
  if (!periods.includes(cmp.b)) cmp.b = now;
  if (!periods.includes(cmp.a)) cmp.a = periods[periods.indexOf(cmp.b) + 1] ?? periods[0];
  const ra = L.compareRange(cmp.unit, cmp.a);
  const rb = L.compareRange(cmp.unit, cmp.b);
  const opts = { hideFuture: state.settings.hideFuture };
  const ofType = (t) => t.type === rep.type;
  const ta = L.visibleTransactions(state.transactions, ra, opts).filter(ofType);
  const tb = L.visibleTransactions(state.transactions, rb, opts).filter(ofType);
  const grouped = LISTS[rep.group];
  const { rows, total } = grouped
    ? L.compareTotals(ta, tb, grouped.field, state[rep.group], 'Not set')
    : L.compareTotals(ta, tb, 'categoryId', state.categories, 'Uncategorized');
  const label = (k) => L.compareRange(cmp.unit, k).label;
  const select = (which) => `<select class="filter-select cmp-select" data-change="cmp-${which}" aria-label="${which === 'a' ? 'First' : 'Second'} ${cmp.unit}">
    ${periods.map((k) => `<option value="${k}" ${k === cmp[which] ? 'selected' : ''}>${esc(label(k))}</option>`).join('')}</select>`;
  // More spending is bad news (red); more income is good news (green).
  const change = (r) => {
    if (!r.diff) return '<span class="muted">—</span>';
    const good = rep.type === 'income' ? r.diff > 0 : r.diff < 0;
    return `<span class="${good ? 'pos' : 'neg'}">${money(r.diff, { sign: true })}</span>${r.pct == null ? '<small class="cmp-pct">new</small>'
      : `<small class="cmp-pct">${r.pct > 0 ? '+' : ''}${Math.abs(r.pct) >= 100 ? Math.round(r.pct).toLocaleString() : r.pct.toFixed(r.pct % 1 ? 1 : 0)}%</small>`}`;
  };
  const items = rows.map((r) => ({ label: r.name, a: r.a, b: r.b }));
  return `
      <div class="report-tools">
        <div class="seg small">
          <button class="${cmp.unit === 'month' ? 'on' : ''}" data-act="cmp-unit" data-v="month">Months</button>
          <button class="${cmp.unit === 'year' ? 'on' : ''}" data-act="cmp-unit" data-v="year">Years</button>
        </div>
        <div class="seg small">
          <button class="${rep.type === 'expense' ? 'on' : ''}" data-act="rep" data-k="type" data-v="expense">Expense</button>
          <button class="${rep.type === 'income' ? 'on' : ''}" data-act="rep" data-k="type" data-v="income">Income</button>
        </div>
        <div class="seg small" aria-label="Group by">
          ${[['category', 'Category'], ...LIST_KEYS.map((k) => [k, LISTS[k].short])].map(([k, lbl]) => `<button
            class="${(grouped ? rep.group : 'category') === k ? 'on' : ''}" data-act="rep" data-k="group" data-v="${k}">${lbl}</button>`).join('')}
        </div>
      </div>
      <div class="cmp-pick">${select('a')}<button class="link small" data-act="cmp-swap" aria-label="Swap the two ${cmp.unit}s">⇄</button>${select('b')}</div>
      ${!rows.length ? `<p class="empty">No ${rep.type === 'income' ? 'income' : 'spending'} in ${esc(ra.label)} or ${esc(rb.label)}.</p>` : `
      <div class="legend"><span><i style="background:var(--cmp-a)"></i>${esc(ra.label)}</span><span><i style="background:var(--accent)"></i>${esc(rb.label)}</span></div>
      ${compareChart(items, ra.label, rb.label)}
      ${moneyTable([grouped ? grouped.one : 'Category', esc(ra.label), esc(rb.label), 'Change'],
    rows.map((r) => [esc(r.name), money(r.a), money(r.b), change(r)]),
    [['Total', money(total.a), money(total.b), change(total)]])}`}`;
}

function compareChart(items, labelA, labelB) {
  const bw = 16; const inner = 3; const gap = 26; const top = 22; const bottom = 34; const H = 260;
  const gw = bw * 2 + inner;
  const W = Math.max(320, items.length * (gw + gap) + gap);
  const ch = H - top - bottom;
  const max = Math.max(...items.map((i) => Math.max(Math.abs(i.a), Math.abs(i.b)))) || 1;
  const bars = items.map((it, i) => {
    const x = gap + i * (gw + gap);
    const ha = it.a ? Math.max(2, (Math.abs(it.a) / max) * ch) : 0;
    const hb = it.b ? Math.max(2, (Math.abs(it.b) / max) * ch) : 0;
    return `<rect x="${x}" y="${top + ch - ha}" width="${bw}" height="${ha}" rx="3" fill="var(--cmp-a)"><title>${esc(it.label)}, ${esc(labelA)}: ${esc(money(it.a))}</title></rect>
      <rect x="${x + bw + inner}" y="${top + ch - hb}" width="${bw}" height="${hb}" rx="3" fill="var(--accent)"><title>${esc(it.label)}, ${esc(labelB)}: ${esc(money(it.b))}</title></rect>
      <text x="${x + gw / 2}" y="${H - bottom + 20}" class="l">${esc(trunc(it.label, 10))}</text>`;
  }).join('');
  return `<div class="chart-scroll"><svg class="chart" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Comparison chart">
    <line x1="0" x2="${W}" y1="${top + ch}" y2="${top + ch}" class="axis"/>${bars}</svg></div>`;
}

function renderReports() {
  const rep = ui.report;
  const period = repPeriod();
  const txns = L.visibleTransactions(state.transactions, repRange(), { hideFuture: state.settings.hideFuture });
  let body;
  if (rep.mode === 'compare') {
    body = renderCompare();
  } else if (rep.mode === 'categories') {
    const sum = L.summarize(txns, state.categories);
    const grouped = LISTS[rep.group];
    const list = grouped
      ? L.groupTotals(txns.filter((t) => t.type === rep.type), LISTS[rep.group].field, state[rep.group])
      : (rep.type === 'income' ? sum.incomeByCategory : sum.expenseByCategory);
    const total = rep.type === 'income' ? sum.income : sum.expense;
    const items = list.map((c, i) => ({ label: c.name, value: c.amount, color: COLORS[i % COLORS.length] }));
    const fmt = (v) => (rep.unit === '%' ? `${total ? ((v / total) * 100).toFixed(1) : '0.0'}%` : money(v));
    body = `
      <div class="report-tools">
        <div class="seg small">
          <button class="${rep.type === 'expense' ? 'on' : ''}" data-act="rep" data-k="type" data-v="expense">Expense</button>
          <button class="${rep.type === 'income' ? 'on' : ''}" data-act="rep" data-k="type" data-v="income">Income</button>
        </div>
        ${`<div class="seg small" aria-label="Group by">
          ${[['category', 'Category'], ...LIST_KEYS.map((k) => [k, LISTS[k].short])].map(([k, label]) => `<button
            class="${(LISTS[rep.group] ? rep.group : 'category') === k ? 'on' : ''}" data-act="rep" data-k="group" data-v="${k}">${label}</button>`).join('')}
        </div>`}
        <div class="seg small">
          <button class="${rep.chart === 'bar' ? 'on' : ''}" data-act="rep" data-k="chart" data-v="bar" aria-label="Bar chart">▮▮</button>
          <button class="${rep.chart === 'pie' ? 'on' : ''}" data-act="rep" data-k="chart" data-v="pie" aria-label="Pie chart">◔</button>
        </div>
        <div class="seg small">
          <button class="${rep.unit === '$' ? 'on' : ''}" data-act="rep" data-k="unit" data-v="$" aria-label="Show amounts">${esc(state.settings.currency)}</button>
          <button class="${rep.unit === '%' ? 'on' : ''}" data-act="rep" data-k="unit" data-v="%" aria-label="Show percentages">%</button>
        </div>
      </div>
      ${!items.length ? '<p class="empty">No data for this period.</p>' : rep.chart === 'bar'
    ? `${legend(items)}${barChart(items, fmt)}${moneyTable(
      [grouped ? LISTS[rep.group].one : 'Category', 'Amount', '%'],
      list.map((c) => [esc(c.name), money(c.amount), `${total ? ((c.amount / total) * 100).toFixed(1) : '0.0'}%`]),
      [['Total', money(total), '100%']],
    )}` : pieChart(items, fmt)}`;
  } else {
    const flow = L.cashFlow(txns, repRange(), period);
    const sum = L.summarize(txns, state.categories);
    const byMonth = period === 'yearly' || period === 'quarterly';
    const firstCol = { all: 'Year', yearly: 'Month', quarterly: 'Month' }[period] ?? 'Day';
    // Days with nothing recorded are left out of the table; months and years are always listed.
    const shown = byMonth || period === 'all' ? flow : flow.filter((b) => b.income || b.expense);
    const net = (i, e) => { const v = L.round2(Math.abs(i) - Math.abs(e)); return `<span class="${v < 0 ? 'neg' : 'pos'}">${money(v, { sign: true })}</span>`; };
    const rowLabel = (b) => (period === 'monthly' ? `${b.label} ${esc(repRange().label.split(' ')[0].slice(0, 3))}` : esc(b.label));
    const foot = [['Total', money(sum.income), money(sum.expense), net(sum.income, sum.expense)]];
    if (byMonth) {
      // Average over months that have started (so the current year is not diluted by future months).
      const thisMonth = L.toISO(new Date()).slice(0, 7);
      const months = flow.filter((b) => b.key <= thisMonth).length || flow.length;
      foot.push(['Avg / month', money(sum.income / months), money(sum.expense / months), net(sum.income / months, sum.expense / months)]);
    }
    const table = shown.length ? moneyTable([firstCol, 'Income', 'Expense', 'Net'],
      shown.map((b) => [rowLabel(b), money(b.income), money(b.expense), net(b.income, b.expense)]), foot) : '';
    body = `
      <div class="legend"><span><i style="background:var(--green)"></i>Income</span><span><i style="background:var(--red)"></i>Expense</span></div>
      ${flow.some((b) => b.income || b.expense) ? flowChart(flow) : '<p class="empty">No data for this period.</p>'}
      <div class="flow-sum">
        <span>Income <b class="pos">${money(sum.income)}</b></span>
        <span>Expense <b class="neg">${money(sum.expense)}</b></span>
        <span>Net <b>${money(sum.balance, { sign: true })}</b></span>
      </div>
      ${flow.some((b) => b.income || b.expense) ? table : ''}`;
  }
  return `
  <header class="bar">
    <button class="link" data-act="back">‹ Back</button>
    <h1 class="title">${rep.mode === 'compare' ? 'Compare' : esc(repRange().label)}</h1>
    <span></span>
  </header>
  <div class="report" ${rep.mode === 'compare' ? '' : 'data-swipe'}>
    ${rep.mode === 'compare' ? '' : `<div class="subbar center">
      <div class="seg period-seg" role="tablist" aria-label="Report period">
        ${REPORT_PERIODS.map(([v, label]) => `<button role="tab" class="${period === v ? 'on' : ''}" aria-selected="${period === v}" data-act="rep-period" data-v="${v}">${label}</button>`).join('')}
      </div>
    </div>`}
    ${period === 'all' || rep.mode === 'compare' ? '' : `<div class="arrows">
      <button class="arrow" data-act="prev" aria-label="Previous period">‹</button>
      <button class="arrow" data-act="next" aria-label="Next period">›</button>
    </div>`}
    <div class="subbar center">
      <div class="seg">
        <button class="${rep.mode === 'categories' ? 'on' : ''}" data-act="rep" data-k="mode" data-v="categories">Categories</button>
        <button class="${rep.mode === 'flow' ? 'on' : ''}" data-act="rep" data-k="mode" data-v="flow">Cash Flow</button>
        <button class="${rep.mode === 'compare' ? 'on' : ''}" data-act="rep" data-k="mode" data-v="compare">Compare</button>
      </div>
    </div>
    ${body}
  </div>`;
}

const legend = (items) => `<div class="legend">${items.map((i) => `<span><i style="background:${i.color}"></i>${esc(i.label)}</span>`).join('')}</div>`;
const trunc = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function barChart(items, fmt) {
  const bw = 56; const gap = 30; const top = 34; const bottom = 34; const H = 280;
  const W = Math.max(320, items.length * (bw + gap) + gap);
  const ch = H - top - bottom;
  const max = Math.max(...items.map((i) => Math.abs(i.value))) || 1;
  const bars = items.map((it, i) => {
    const h = Math.max(2, (Math.abs(it.value) / max) * ch);
    const x = gap + i * (bw + gap);
    const y = top + ch - h;
    return `<rect x="${x}" y="${y}" width="${bw}" height="${h}" rx="6" fill="${it.color}"><title>${esc(it.label)}: ${esc(fmt(it.value))}</title></rect>
      <text x="${x + bw / 2}" y="${y - 8}" class="v">${esc(fmt(it.value))}</text>
      <text x="${x + bw / 2}" y="${H - bottom + 20}" class="l">${esc(trunc(it.label, 11))}</text>`;
  }).join('');
  return `<div class="chart-scroll"><svg class="chart" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Bar chart by category">
    <line x1="0" x2="${W}" y1="${top + ch}" y2="${top + ch}" class="axis"/>${bars}</svg></div>`;
}

function pieChart(items, fmt) {
  const total = items.reduce((n, i) => n + Math.abs(i.value), 0) || 1;
  const cx = 130; const cy = 130; const R = 120; const r = 70;
  let a = -Math.PI / 2;
  const pt = (rad, ang) => `${(cx + rad * Math.cos(ang)).toFixed(2)} ${(cy + rad * Math.sin(ang)).toFixed(2)}`;
  const slices = items.filter((it) => it.value).map((it) => {
    const frac = Math.abs(it.value) / total;
    if (frac >= 0.9999) {
      return `<circle cx="${cx}" cy="${cy}" r="${(R + r) / 2}" fill="none" stroke="${it.color}" stroke-width="${R - r}"><title>${esc(it.label)}</title></circle>`;
    }
    const a2 = a + frac * Math.PI * 2;
    const large = frac > 0.5 ? 1 : 0;
    const d = `M ${pt(R, a)} A ${R} ${R} 0 ${large} 1 ${pt(R, a2)} L ${pt(r, a2)} A ${r} ${r} 0 ${large} 0 ${pt(r, a)} Z`;
    a = a2;
    return `<path d="${d}" fill="${it.color}"><title>${esc(it.label)}: ${esc(fmt(it.value))}</title></path>`;
  }).join('');
  return `<div class="pie-wrap">
    <svg class="chart pie" viewBox="0 0 260 260" width="260" height="260" role="img" aria-label="Pie chart by category">${slices}</svg>
    <ul class="pie-legend">${items.map((i) => `<li><i style="background:${i.color}"></i><span>${esc(i.label)}</span><b>${esc(fmt(i.value))}</b></li>`).join('')}</ul>
  </div>`;
}

function flowChart(flow) {
  const bw = flow.length > 14 ? 9 : 18; const inner = 3; const gap = flow.length > 14 ? 10 : 22;
  const top = 20; const bottom = 30; const H = 260;
  const gw = bw * 2 + inner;
  const W = Math.max(320, flow.length * (gw + gap) + gap);
  const ch = H - top - bottom;
  const max = Math.max(...flow.map((b) => Math.max(Math.abs(b.income), Math.abs(b.expense)))) || 1;
  const bars = flow.map((b, i) => {
    const x = gap + i * (gw + gap);
    const hi = (Math.abs(b.income) / max) * ch; const he = (Math.abs(b.expense) / max) * ch;
    return `<rect x="${x}" y="${top + ch - hi}" width="${bw}" height="${hi}" rx="3" fill="var(--green)"><title>${esc(b.label)} income: ${esc(money(b.income))}</title></rect>
      <rect x="${x + bw + inner}" y="${top + ch - he}" width="${bw}" height="${he}" rx="3" fill="var(--red)"><title>${esc(b.label)} expense: ${esc(money(b.expense))}</title></rect>
      <text x="${x + gw / 2}" y="${H - bottom + 18}" class="l">${esc(b.label)}</text>`;
  }).join('');
  return `<div class="chart-scroll"><svg class="chart" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Cash flow chart">
    <line x1="0" x2="${W}" y1="${top + ch}" y2="${top + ch}" class="axis"/>${bars}</svg></div>`;
}

// ---------- Sheets (dialogs) ----------

const sheet = $('#sheet');
let sheetHandlers = {};

function openSheet(html, handlers = {}) {
  $('#sheet-body').innerHTML = html;
  sheetHandlers = handlers;
  if (!sheet.open) sheet.showModal();
  const focus = $('#sheet-body [autofocus]');
  if (focus) focus.focus();
}

function closeSheet() {
  if (sheet.open) sheet.close();
}

sheet.addEventListener('click', (e) => {
  if (e.target === sheet) return closeSheet(); // backdrop
  const el = e.target.closest('[data-sact]');
  if (el) sheetHandlers[el.dataset.sact]?.(el, e);
});
// Tapping + − × ÷ must not take the focus (and the phone's keyboard) away from Amount.
['pointerdown', 'mousedown'].forEach((ev) => sheet.addEventListener(ev, (e) => { if (e.target.closest('.calc-ops')) e.preventDefault(); }));
sheet.addEventListener('change', (e) => sheetHandlers.change?.(e.target));
sheet.addEventListener('input', (e) => sheetHandlers.input?.(e.target));
sheet.addEventListener('submit', (e) => {
  e.preventDefault();
  sheetHandlers.submit?.(e.target);
});

function openChoices(title, options, current, onPick) {
  openSheet(`<div class="form"><h2>${esc(title)}</h2><div class="choices">
    ${options.map((o) => `<button class="choice ${o.value === current ? 'on' : ''}" data-sact="pick" data-v="${esc(o.value)}">
      <span>${esc(o.label)}</span>${o.value === current ? '<span aria-label="selected">✓</span>' : ''}</button>`).join('')}
    </div><div class="actions"><button class="btn" data-sact="cancel">Cancel</button></div></div>`, {
    cancel: closeSheet,
    pick: (el) => { closeSheet(); onPick(el.dataset.v); },
  });
}

/** The default main category set on a category (Categories tab), if it still exists. */
function defaultMainFor(categoryId) {
  const id = catById(categoryId)?.mainCategoryId;
  return id && itemById('mainCategories', id) ? id : '';
}

function catOptions(selected) {
  const cats = state.categories;
  return `<option value="" ${!selected ? 'selected' : ''}>Uncategorized</option>
    ${cats.map((c) => `<option value="${esc(c.id)}" ${c.id === selected ? 'selected' : ''}>${esc(`${c.icon} ${c.name}`)}</option>`).join('')}`;
}

function defaultDate() {
  const today = L.toISO(new Date());
  const r = range();
  return L.inRange(today, r) ? today : r.start;
}

/**
 * opts (optional): { draft: prefilled fields for a new transaction, title, submitLabel, savedToast, yearButtons,
 *   onSaved(newId): called before saving, e.g. to mark an uploaded line as moved }
 */
/** Moves the date in the open transaction form by whole years (29 Feb becomes 28 Feb when needed). */
function shiftYear(n) {
  const input = $('#tx-form [name=date]');
  if (input?.value) input.value = L.addMonths(input.value, 12 * n);
}

// + − × ÷ under Amount, or beside it when Date has its own row: phone number pads do not have them.
const CALC_OPS = `<div class="calc-ops" role="group" aria-label="Calculate the amount">
      ${[['+', 'Plus'], ['−', 'Minus'], ['×', 'Times'], ['÷', 'Divided by']].map(([op, name]) => `<button type="button" data-sact="op" data-op="${op}" aria-label="${name}">${op}</button>`).join('')}
    </div>`;
function insertOp(el) {
  const input = el.closest('form').amount;
  input.focus();
  input.setRangeText(el.dataset.op, input.selectionStart, input.selectionEnd, 'end');
  showCalc(input);
}
/** Leaving Amount: a finished formula becomes its result. */
function settleCalc(input) {
  const v = L.isFormula(input.value) ? L.calcAmount(input.value) : NaN;
  if (Number.isFinite(v)) { input.value = v; showCalc(input); }
}

/** Shows what a formula in Amount comes to, next to the label. */
function showCalc(input) {
  const v = L.isFormula(input.value) ? L.calcAmount(input.value) : NaN;
  const cur = input.form.currency?.value; // only the Assets form has one
  const shown = cur === 'INR' ? formatINR : (cur ? usdText : money);
  input.form.querySelector('.calc-result').textContent = Number.isFinite(v) ? `= ${shown(v)}` : '';
}

function openTxForm(tx, type = 'expense', opts = {}) {
  const t = tx ?? {
    type, amount: '', categoryId: ui.categoryId || '', date: defaultDate(), note: '', comments: '',
    mainCategoryId: ui.mainCategoryId || '', shopId: '', payMethodId: '', ...(opts.draft || {}),
  };
  // A new transaction starts with the first category (what the dropdown shows) and that category's default main category.
  if (!tx && !t.categoryId && !opts.draft && state.categories.length) t.categoryId = state.categories[0].id;
  if (!tx && t.categoryId && !t.mainCategoryId) t.mainCategoryId = defaultMainFor(t.categoryId);
  const firstMatch = L.matchRule(state.rules, t.note);
  let lastRule = firstMatch?.rule.id ?? null; // apply a rule only when the matching rule changes
  const listField = (k) => `<label class="field"><span>${LISTS[k].one}</span>
    <select name="${LISTS[k].field}">${itemOptions(k, t[LISTS[k].field])}</select></label>`;
  openSheet(`
  <form class="form tx-compact" id="tx-form">
    <h2>${esc(opts.title ?? `${tx ? 'Edit' : 'New'} ${t.type === 'income' ? 'Income' : 'Expense'}`)}</h2>
    <div class="seg full" role="radiogroup" aria-label="Type">
      <label><input type="radio" name="type" value="expense" ${t.type !== 'income' ? 'checked' : ''}><span>Expense</span></label>
      <label><input type="radio" name="type" value="income" ${t.type === 'income' ? 'checked' : ''}><span>Income</span></label>
    </div>
    <label class="field"><span>Note</span><input name="note" maxlength="80" value="${esc(t.note)}" placeholder="Optional" autocomplete="off" ${tx || opts.draft ? '' : 'autofocus'}>
      <small class="field-hint rule-hint" aria-live="polite">${firstMatch ? esc(`Filled in by the rule for “${firstMatch.text}”`) : ''}</small></label>
    <div class="pair">
    <label class="field"><span>Amount (${esc(state.settings.currency)}) <b class="calc-result" aria-live="polite"></b></span>
      <input name="amount" type="text" inputmode="decimal" autocomplete="off" maxlength="100" required value="${esc(t.amount)}"></label>
    ${opts.yearButtons ? CALC_OPS : `<label class="field"><span>Date</span><input name="date" type="date" required value="${esc(t.date)}"></label>`}
    </div>
    ${opts.yearButtons ? '' : CALC_OPS}
    ${opts.yearButtons ? `<div class="field"><label for="tx-date">Date <span class="label-hint">(− / + change the year)</span></label>
      <div class="date-year">
        <button type="button" class="year-btn" data-sact="year-down" aria-label="One year earlier">−</button>
        <input id="tx-date" name="date" type="date" required value="${esc(t.date)}">
        <button type="button" class="year-btn" data-sact="year-up" aria-label="One year later">+</button>
      </div></div>` : ''}
    <div class="pair">
    <label class="field"><span>Category</span><select name="categoryId">${catOptions(t.categoryId)}</select></label>
    ${listField('mainCategories')}
    </div>
    <div class="pair">
    ${listField('shops')}
    ${listField('payMethods')}
    </div>
    <label class="field"><span>Comments</span><textarea name="comments" rows="2" maxlength="1000"
      placeholder="Optional: any details you want to remember">${esc(t.comments ?? '')}</textarea></label>
    <label class="check-row"><input type="checkbox" name="deletable" ${t.keep ? '' : 'checked'}>
      <span>Delete with “Delete transactions”: <b class="yes-no">${t.keep ? 'No' : 'Yes'}</b></span></label>
    ${tx ? '<button type="button" class="btn copy-wide" data-sact="copy">⧉ Copy to next month</button>' : ''}
    <div class="actions">
      ${tx ? '<button type="button" class="btn danger" data-sact="delete">Delete</button>' : ''}
      <button type="button" class="btn" data-sact="cancel">Cancel</button>
      <button type="submit" class="btn primary">${esc(opts.submitLabel ?? 'Save')}</button>
    </div>
  </form>`, {
    cancel: closeSheet,
    op: insertOp,
    input: (el) => {
      if (el.name === 'amount') showCalc(el);
      if (el.name !== 'note') return;
      const match = L.matchRule(state.rules, el.value);
      const rule = match?.rule;
      $('#tx-form .rule-hint').textContent = match ? `Filled in by the rule for “${match.text}”` : '';
      if ((rule?.id ?? null) === lastRule) return;
      lastRule = rule?.id ?? null;
      if (rule) applyRule($('#tx-form'), rule);
    },
    copy: () => copyTx(tx.id),
    'year-down': () => shiftYear(-1),
    'year-up': () => shiftYear(1),
    delete: () => {
      if (!confirm('Delete this transaction?')) return;
      state.transactions = state.transactions.filter((x) => x.id !== tx.id);
      save(); closeSheet(); render(); toast('Transaction deleted');
    },
    change: (el) => {
      const form = $('#tx-form');
      if (el.name === 'categoryId' && el.value) {
        // Use the category's default main category; without one, suggest the last one used with it.
        const main = defaultMainFor(el.value);
        if (main) form.mainCategoryId.value = main;
        else if (!form.mainCategoryId.value) {
          const last = L.sortTransactions(state.transactions.filter((x) => x.categoryId === el.value && itemById('mainCategories', x.mainCategoryId)))[0];
          if (last) form.mainCategoryId.value = last.mainCategoryId;
        }
      }
      if (el.name === 'amount') settleCalc(el);
      if (el.name === 'deletable') $('#tx-form .yes-no').textContent = el.checked ? 'Yes' : 'No';
      if (el.name !== 'type') return;
      if (!opts.title) $('#tx-form h2').textContent = `${tx ? 'Edit' : 'New'} ${el.value === 'income' ? 'Income' : 'Expense'}`;
    },
    submit: (form) => {
      const fd = new FormData(form);
      const amount = L.calcAmount(fd.get('amount'));
      if (!Number.isFinite(amount)) { form.amount.focus(); return toast(L.isFormula(fd.get('amount')) ? 'Check the amount: the formula is not complete' : 'Enter an amount'); }
      const rec = {
        type: fd.get('type') === 'income' ? 'income' : 'expense',
        amount,
        categoryId: fd.get('categoryId') || null,
        date: String(fd.get('date')),
        note: String(fd.get('note') || '').trim(),
        comments: String(fd.get('comments') || '').trim(),
        keep: !fd.get('deletable'), // true: "Delete transactions" leaves it alone
      };
      for (const k of LIST_KEYS) {
        let v = fd.get(LISTS[k].field) || null;
        if (v && v.startsWith('new:')) { // a recognised store that is not in the list yet, e.g. Walmart
          const name = v.slice(4);
          const found = state[k].find((x) => x.name.toLowerCase() === name.toLowerCase());
          if (found) v = found.id;
          else { const it = { id: L.uid(), name, icon: LISTS[k].icon }; state[k].push(it); v = it.id; }
        }
        rec[LISTS[k].field] = v;
      }
      if (!tx && opts.draft?.importedFrom) rec.importedFrom = opts.draft.importedFrom;
      const live = tx && state.transactions.find((x) => x.id === tx.id);
      if (live) Object.assign(live, rec);
      else {
        const id = tx?.id ?? L.uid();
        state.transactions.push({ id, createdAt: tx?.createdAt ?? Date.now(), ...rec });
        opts.onSaved?.(id);
      }
      save(); closeSheet(); render();
      toast(opts.savedToast ?? (tx ? 'Transaction updated' : `${rec.type === 'income' ? 'Income' : 'Expense'} of ${money(amount)} added`));
    },
  });
}

function itemOptions(key, selected) {
  const fresh = String(selected || '').startsWith('new:')
    ? `<option value="${esc(selected)}" selected>${esc(`${LISTS[key].icon} ${selected.slice(4)} (new)`)}</option>` : '';
  return `<option value="">None</option>${fresh}${state[key].map((it) => `<option value="${esc(it.id)}" ${it.id === selected ? 'selected' : ''}>${esc(`${it.icon} ${it.name}`)}</option>`).join('')}`;
}

function openItemForm(key, it) {
  const cfg = LISTS[key];
  const icon = it?.icon ?? cfg.icon;
  const icons = ICONS.includes(icon) ? ICONS : [icon, ...ICONS];
  openSheet(`
  <form class="form" id="item-form">
    <h2>${it ? 'Edit' : 'New'} ${cfg.one}</h2>
    <label class="field"><span>Name</span><input name="name" maxlength="40" required value="${esc(it?.name ?? '')}" ${it ? '' : 'autofocus'}></label>
    <fieldset class="icons"><legend>Icon</legend>
      ${icons.map((i) => `<label><input type="radio" name="icon" value="${esc(i)}" ${i === icon ? 'checked' : ''}><span>${esc(i)}</span></label>`).join('')}
    </fieldset>
    <div class="actions">
      ${it ? '<button type="button" class="btn danger" data-sact="delete">Delete</button>' : ''}
      <button type="button" class="btn" data-sact="cancel">Cancel</button>
      <button type="submit" class="btn primary">Save</button>
    </div>
  </form>`, {
    cancel: closeSheet,
    delete: () => { closeSheet(); deleteItem(key, it.id); },
    submit: (form) => {
      const fd = new FormData(form);
      const name = String(fd.get('name')).trim();
      if (!name) return toast('Enter a name');
      if (state[key].some((x) => x.id !== it?.id && x.name.toLowerCase() === name.toLowerCase())) return toast(`“${name}” already exists`);
      const rec = { name, icon: String(fd.get('icon') || cfg.icon) };
      const live = it && itemById(key, it.id);
      if (live) Object.assign(live, rec);
      else state[key].push({ id: it?.id ?? L.uid(), ...rec });
      save(); closeSheet(); render();
    },
  });
}

/**
 * Deleting a category, main category, shop or pay method. When transactions use it, a warning shows how many
 * (with their dates and total) and lets them move to another item instead of being left without one.
 * key: 'categories' or a LISTS key. Transactions, Note rules (and, for a main category, categories that
 * default to it) move to the chosen item, or are cleared.
 */
function confirmDelete(key, id) {
  const isCat = key === 'categories';
  const field = isCat ? 'categoryId' : LISTS[key].field;
  const one = isCat ? 'category' : LISTS[key].one.toLowerCase();
  const items = state[key] ?? [];
  const it = items.find((x) => x.id === id);
  if (!it) return;
  const used = state.transactions.filter((t) => t[field] === id);
  const rules = state.rules.filter((r) => r[field] === id).length;
  const cats = key === 'mainCategories' ? state.categories.filter((c) => c.mainCategoryId === id).length : 0;
  const apply = (to) => {
    state[key] = items.filter((x) => x.id !== id);
    const target = to && state[key].some((x) => x.id === to) ? to : null;
    used.forEach((t) => { t[field] = target; });
    state.rules.forEach((r) => { if (r[field] === id) r[field] = target; });
    if (key === 'mainCategories') state.categories.forEach((c) => { if (c.mainCategoryId === id) c.mainCategoryId = target; });
    save(); render();
    toast(`Deleted “${it.name}”${used.length ? `; ${used.length} transaction${used.length === 1 ? '' : 's'} ${target ? `moved to “${items.find((x) => x.id === target).name}”` : (isCat ? 'now Uncategorized' : `now have no ${one}`)}` : ''}`);
  };
  if (!used.length) {
    const also = [rules && `${rules} Note rule${rules === 1 ? '' : 's'}`, cats && `${cats} categor${cats === 1 ? 'y' : 'ies'}`].filter(Boolean);
    if (confirm(`Delete “${it.name}”?${also.length ? ` ${also.join(' and ')} use${also.length === 1 && (rules || cats) === 1 ? 's' : ''} it and will have no ${one}.` : ''}`)) apply(null);
    return;
  }
  const dates = used.map((t) => t.date).sort();
  const total = used.reduce((n, t) => n + (t.type === 'income' ? 0 : Math.abs(Number(t.amount) || 0)), 0);
  const income = used.reduce((n, t) => n + (t.type === 'income' ? Math.abs(Number(t.amount) || 0) : 0), 0);
  const label = (x) => `${x.icon ? `${x.icon} ` : ''}${x.name}`;
  const others = items.filter((x) => x.id !== id);
  const n = used.length;
  openSheet(`<div class="form">
    <h2>⚠️ Delete “${esc(it.name)}”?</h2>
    <div class="warn-box">
      <b>${n} transaction${n === 1 ? ' uses' : 's use'} this ${esc(one)}.</b>
      <small>${esc(L.formatDateLong(dates[0]))}${n > 1 ? ` to ${esc(L.formatDateLong(dates[n - 1]))}` : ''}
        · ${total ? `${esc(money(total))} spent` : ''}${total && income ? ', ' : ''}${income ? `${esc(money(income))} received` : ''}</small>
      ${rules || cats ? `<small>Also used by ${[rules && `${rules} Note rule${rules === 1 ? '' : 's'}`, cats && `${cats} categor${cats === 1 ? 'y' : 'ies'} (default main category)`].filter(Boolean).join(' and ')}.</small>` : ''}
    </div>
    <label class="field"><span>What should happen to ${n === 1 ? 'it' : 'them'}?</span><select name="moveTo">
      <option value="">${isCat ? 'Make them Uncategorized' : `Leave them with no ${esc(one)}`}</option>
      ${others.map((x) => `<option value="${esc(x.id)}">Move to ${esc(label(x))}</option>`).join('')}
    </select></label>
    <div class="actions">
      <button type="button" class="btn" data-sact="cancel">Cancel</button>
      <button type="button" class="btn danger-btn" data-sact="go">Delete</button>
    </div></div>`, {
    cancel: closeSheet,
    go: () => { const to = $('#sheet-body select[name=moveTo]').value; closeSheet(); apply(to); },
  });
}

function deleteItem(key, id) { confirmDelete(key, id); }

function openCatForm(cat) {
  const icon = cat?.icon ?? ICONS[0];
  openSheet(`
  <form class="form" id="cat-form">
    <h2>${cat ? 'Edit' : 'New'} Category</h2>
    <label class="field"><span>Name</span><input name="name" maxlength="40" required value="${esc(cat?.name ?? '')}" ${cat ? '' : 'autofocus'}></label>
    <fieldset class="icons"><legend>Icon</legend>
      ${ICONS.map((i) => `<label><input type="radio" name="icon" value="${i}" ${i === icon ? 'checked' : ''}><span>${i}</span></label>`).join('')}
    </fieldset>
    <label class="field"><span>Default main category</span><select name="mainCategoryId">
      <option value="">None</option>
      ${state.mainCategories.map((m) => `<option value="${esc(m.id)}" ${m.id === cat?.mainCategoryId ? 'selected' : ''}>${esc(`${m.icon ?? ''} ${m.name}`.trim())}</option>`).join('')}
    </select><small class="field-hint">Filled in when you choose this category for a transaction; you can still change it.</small></label>
    <label class="field"><span>Monthly spending budget (${esc(state.settings.currency)})</span>
      <input name="budget" type="number" inputmode="decimal" step="0.01" min="0" value="${cat?.budget || ''}" placeholder="Used when Budget Mode is on"></label>
    <div class="actions">
      ${cat ? '<button type="button" class="btn danger" data-sact="delete">Delete</button>' : ''}
      <button type="button" class="btn" data-sact="cancel">Cancel</button>
      <button type="submit" class="btn primary">Save</button>
    </div>
  </form>`, {
    cancel: closeSheet,
    delete: () => { closeSheet(); deleteCategory(cat.id); },
    submit: (form) => {
      const fd = new FormData(form);
      const name = String(fd.get('name')).trim();
      if (!name) return toast('Enter a name');
      const rec = { name, icon: String(fd.get('icon') || '🏷️'), mainCategoryId: String(fd.get('mainCategoryId') || '') || null, budget: L.round2(parseFloat(fd.get('budget')) || 0) };
      const live = cat && catById(cat.id);
      if (live) Object.assign(live, rec);
      else if (cat) state.categories.push({ ...cat, ...rec });
      else state.categories.push({ id: L.uid(), ...rec });
      save(); closeSheet(); render();
    },
  });
}

function deleteCategory(id) { confirmDelete('categories', id); }

// ---------- Assets (locked screen) ----------
// Opened by holding the Settings tab for 5 seconds or tapping it 5 times, then its own password.
// Unlocked entries live only in memory; leaving the screen or the app locks it again.

let assets = null; // { session, entries, locked, sig } while unlocked
let assetDraft = null; // an unfinished form when the app was left, offered again after unlocking

const vaultSig = () => state.vault.map((r) => r.id + r.iv).join();

const clearAssetFilter = () => { ui.assetFilter = { category: null, main: null, search: '' }; };

function lockAssets() {
  if (!assets) return;
  assets = null;
  ui.assetView = 'list';
  clearAssetFilter();
  const form = $('#asset-form');
  if (form) {
    // A closed form (cancelled or saved) stays in the page until the next one: only an open one is unfinished.
    if (sheet.open) assetDraft = { id: form.dataset.id, ...Object.fromEntries(new FormData(form)) };
    closeSheet();
    $('#sheet-body').innerHTML = '';
  }
}

/** Decrypts what changed (after a save or a sync) and draws the screen again. */
async function refreshAssets() {
  const open = assets;
  if (!open) return;
  const sig = vaultSig();
  const res = await openEntries(open.session, state.vault);
  if (assets !== open) return; // locked meanwhile
  Object.assign(open, res, { sig });
  if (ui.tab === 'assets') render();
}

// USD to INR: the day's rate from frankfurter.dev (a free service; only the two currency names are sent), or one typed in.
const RATE_URL = 'https://api.frankfurter.dev/v2/rate/USD/INR';
const RATE_MAX_AGE = 12 * 36e5;

async function saveRate(open, rate) {
  // "check" keeps older versions of the app from listing it as an asset.
  const rec = await sealEntry(open.session, `rate-${open.session.salt}`, { check: true, at: Date.now(), ...rate });
  if (assets !== open) return;
  state.vault = [...state.vault.filter((r) => r.id !== rec.id), rec];
  save();
  await refreshAssets();
}

/** Gets today's rate. Returns false when it could not (offline); the last rate stays in use. */
async function fetchRate() {
  const open = assets;
  try {
    const res = await fetch(RATE_URL, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal: AbortSignal.timeout(8000) });
    const data = await res.json();
    if (!res.ok || !(data.rate > 0)) return false;
    if (assets === open) await saveRate(open, { rate: data.rate, date: String(data.date), manual: false });
    return true;
  } catch { return false; }
}

function refreshRate() {
  const r = assets?.rate;
  if (r && (r.manual || Date.now() - r.at < RATE_MAX_AGE)) return;
  fetchRate().then((ok) => { if (!ok && assets && !assets.rate) toast('No exchange rate yet: tap “Set the rate” below'); });
}

function openRateForm() {
  const r = assets.rate;
  openSheet(`<form class="form" id="rate-form"><h2>USD to INR rate</h2>
    <label class="field"><span>1 USD = how many INR (₹)</span><input name="rate" type="text" inputmode="decimal" autocomplete="off" maxlength="12" required value="${esc(r?.rate ?? '')}"></label>
    <p class="field-hint">A rate you save stays until you change it. “Today’s rate” goes back to updating by itself.</p>
    <button type="button" class="btn copy-wide" data-sact="today">Use today’s rate</button>
    <div class="actions"><button type="button" class="btn" data-sact="cancel">Cancel</button><button type="submit" class="btn primary">Save</button></div></form>`, {
    cancel: closeSheet,
    today: async (el) => {
      el.disabled = true;
      const ok = await fetchRate();
      el.disabled = false;
      if (!el.isConnected || !assets) return;
      if (ok) { closeSheet(); toast('Rate updated'); } else toast('Could not get the rate. Check your connection.');
    },
    submit: async (form) => {
      const rate = Number(form.rate.value.trim().replace(',', '.'));
      if (!(rate > 0) || !Number.isFinite(rate)) return toast('Enter a rate, e.g. 92.40');
      const open = assets;
      closeSheet();
      if (open) await saveRate(open, { rate, date: L.toISO(new Date()), manual: true });
    },
  });
}

const usdText = (n) => (n === null ? '$ —' : L.formatMoney(n, '$'));
const inrText = (n) => (n === null ? '₹ —' : formatINR(n));
const bothText = (v) => `<span class="${(v.usd ?? v.inr) < 0 ? 'neg' : ''}">${usdText(v.usd)}</span><small>${inrText(v.inr)}</small>`;

function askAssets() {
  if (assets || sheet.open) return;
  const isNew = !state.vault.length;
  const field = (name, label) => `<label class="field"><span>${label}</span><input name="${name}" type="password" required autocomplete="off" ${name === 'password' ? 'autofocus' : ''}></label>`;
  openSheet(`<form class="form" id="unlock-form">
    <h2>${isNew ? 'Set a password' : 'Enter password'}</h2>
    ${isNew ? '<p class="sheet-text">Use a different password from your sign-in. It cannot be reset: without it, what you save here cannot be read by anyone.</p>' : ''}
    ${field('password', 'Password')}${isNew ? field('again', 'Password again') : ''}
    <p class="field-hint login-error" role="alert"></p>
    <div class="actions"><button type="button" class="btn" data-sact="cancel">Cancel</button>
      <button type="submit" class="btn primary">${isNew ? 'Set password' : 'Open'}</button></div></form>`, {
    cancel: closeSheet,
    submit: async (form) => {
      const btn = form.querySelector('[type=submit]');
      if (btn.disabled) return;
      const fail = (msg) => { form.querySelector('.login-error').textContent = msg; form.password.focus(); };
      const password = form.password.value;
      if (isNew && password.length < 6) return fail('Use at least 6 characters.');
      if (isNew && password !== form.again.value) return fail('The two passwords are not the same.');
      btn.disabled = true;
      let session = null;
      try {
        if (isNew && !state.vault.length) {
          const made = await createVault(password, L.uid());
          if (!form.isConnected || !sheet.open) return;
          session = made.session;
          state.vault.push(made.record);
          save();
        } else session = await unlockVault(password, state.vault);
        if (!form.isConnected || !sheet.open) return;
        if (!session) { form.password.value = ''; return fail('Wrong password.'); }
        const res = await openEntries(session, state.vault);
        if (!form.isConnected || !sheet.open || document.hidden) return;
        assets = { session, ...res, sig: vaultSig() };
      } catch { return fail('This needs a secure (https) connection.'); } finally { btn.disabled = false; }
      closeSheet();
      ui.tab = 'assets';
      render();
      refreshRate();
      $('#screen').scrollTop = 0;
      if (assetDraft) { const d = assetDraft; assetDraft = null; openAssetForm(assets.entries.find((e) => e.id === d.id), d); }
    },
  });
}

const assetList = (list, r) => `<ul class="list">${list.map((e) => `<li><button class="row" data-act="asset-edit" data-id="${esc(e.id)}">
      <span class="row-main"><span class="row-title">${esc(e.title)}</span>
        <span class="row-sub">${esc([L.formatDateLong(e.date), e.main, e.category].filter(Boolean).join(' · '))}</span>
        ${e.notes ? `<span class="row-sub">${esc(e.notes.replace(/\s+/g, ' '))}</span>` : ''}</span>
      <span class="row-amount both">${bothText(inBoth(e.amount, e.currency, r?.rate))}</span>
      <span class="chev" aria-hidden="true">›</span></button></li>`).join('') || '<li class="empty">Nothing here yet. Tap + to add one.</li>'}
  </ul>`;

/** Totals per Asset Category or Asset Main Category, biggest first, with bars. */
function assetReport(list, r) {
  const groups = groupAssets(list, ui.assetView, r?.rate);
  const top = Math.max(0, ...groups.map((g) => g.share ?? 0));
  return `<ul class="list">${groups.map((g) => `<li><div class="row asset-group">
      <span class="row-main"><span class="row-title">${esc(g.name)}</span>
        <span class="row-sub">${g.count} asset${g.count === 1 ? '' : 's'}${g.share === null ? '' : ` · ${g.share.toFixed(1)}%`}</span>
        ${g.share === null ? '' : `<span class="asset-bar" aria-hidden="true"><i style="width:${((g.share / top) * 100).toFixed(1)}%"></i></span>`}</span>
      <span class="row-amount both">${bothText(g)}</span></div></li>`).join('')}
  </ul>`;
}

/** The assets shown on the screen as an Excel file. Unlike the app's own copy, the file is not encrypted. */
function exportAssets() {
  const list = assets ? shownAssets() : [];
  if (!list.length) return;
  const part = list.length < assets.entries.length ? `Only the ${list.length} of ${assets.entries.length} assets shown by your filters will be exported. ` : '';
  if (!confirm(`${part}The Excel file will not have a password: anyone who opens it can read your assets. Export?`)) return;
  download(`assets-${L.toISO(new Date())}.xlsx`, buildXlsx(assetSheets(list, assets.rate)), XLSX_TYPE);
}

/** The assets left by the category, main category and text filters. */
function shownAssets() {
  const f = ui.assetFilter;
  return filterAssets(assets.entries, f).filter((e) => {
    const v = inBoth(e.amount, e.currency, assets.rate?.rate);
    return L.matchesSearch(f.search, [e.title, e.notes, e.category, e.main, e.date, L.formatDateLong(e.date), e.amount, v.usd ?? '', usdText(v.usd), v.inr ?? '', inrText(v.inr)].join(' '));
  });
}

function assetFilters() {
  const select = (key, all, label) => {
    const names = assetNames(assets.entries, key);
    if (!names.some(([k]) => k === ui.assetFilter[key])) ui.assetFilter[key] = null; // the last one was renamed or deleted
    const at = names.findIndex(([k]) => k === ui.assetFilter[key]);
    return `<select class="filter-select" data-change="asset-filter" data-key="${key}" aria-label="${label}">
      <option value="-1">${all}</option>${names.map(([, name], i) => `<option value="${i}" ${i === at ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select>`;
  };
  return `<div class="filter-row">${select('main', 'All main categories', 'Filter by asset main category')}${select('category', 'All categories', 'Filter by asset category')}</div>
  <div class="search-row"><input type="search" id="asset-search" class="search-input" placeholder="🔍 Search title, notes, amount…" aria-label="Search assets"
    value="${esc(ui.assetFilter.search)}" autocomplete="off" enterkeyhint="search"></div>`;
}

/** The list or report, total and export for the assets shown; redrawn alone while typing in the search box. */
function assetResults() {
  const all = assets.entries.length;
  const list = shownAssets();
  const r = assets.rate;
  const f = ui.assetFilter;
  const on = f.category !== null || f.main !== null || f.search.trim() !== '';
  return `${on ? `<p class="list-note">Showing ${list.length} of ${all} <button class="link small" data-act="asset-clear">Clear filters</button></p>` : ''}
  ${on && !list.length ? '<ul class="list"><li class="empty">No assets match these filters.</li></ul>' : (ui.assetView === 'list' || !list.length ? assetList(list, r) : assetReport(list, r))}
  ${list.length ? `<div class="asset-total"><span>Total</span><span class="both">${bothText(totalBoth(list, r?.rate))}</span></div>` : ''}
  <p class="list-note">${r ? `1 USD = ${formatINR(r.rate)} · ${r.manual ? 'set by you' : esc(L.formatDateLong(r.date))}` : 'No exchange rate yet'}
    <button class="link small" data-act="asset-rate">${r ? 'Change' : 'Set the rate'}</button></p>
  ${list.length ? '<p class="list-note"><button class="btn" data-act="asset-export">Export to Excel</button></p>' : ''}`;
}

function renderAssets() {
  if (assets.sig !== vaultSig()) refreshAssets();
  const list = assets.entries;
  return `
  <header class="bar">
    <button class="link" data-act="assets-close">‹ Close</button>
    <h1 class="title">Assets</h1>
    <button class="link plus" data-act="asset-add" aria-label="Add asset">+</button>
  </header>
  ${assets.locked ? `<p class="list-note">${assets.locked} item${assets.locked === 1 ? '' : 's'} saved with a different password cannot be shown.</p>` : ''}
  ${list.length ? `<div class="subbar center"><div class="seg small" aria-label="Show">
    ${[['list', 'Assets'], ['category', 'Category'], ['main', 'Main Category']].map(([v, label]) => `<button class="${ui.assetView === v ? 'on' : ''}" aria-pressed="${ui.assetView === v}" data-act="asset-view" data-v="${v}">${label}</button>`).join('')}
  </div></div>` : ''}
  ${list.length ? assetFilters() : ''}
  <div id="asset-results">${assetResults()}</div>`;
}

function openAssetForm(entry, draft) {
  // A new asset starts with the categories being filtered on.
  const filteredName = (key) => (ui.assetFilter[key] ? assetNames(assets.entries, key).find(([k]) => k === ui.assetFilter[key])?.[1] ?? '' : '');
  const v = { date: L.toISO(new Date()), title: '', amount: '', currency: 'USD', category: filteredName('category'), main: filteredName('main'), notes: '', ...entry, ...draft };
  const names = (key) => [...new Set(assets.entries.map((e) => e[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const pick = (name, label) => `<label class="field"><span>${label}</span><input name="${name}" maxlength="40" value="${esc(v[name])}" list="asset-${name}" autocomplete="off" placeholder="Type or choose">
    <datalist id="asset-${name}">${names(name).map((n) => `<option value="${esc(n)}"></option>`).join('')}</datalist></label>`;
  openSheet(`<form class="form tx-compact" id="asset-form" data-id="${esc(entry?.id ?? '')}">
    <h2>${entry ? 'Edit' : 'New'} Asset</h2>
    <label class="field"><span>Transaction Title</span><input name="title" maxlength="80" required value="${esc(v.title)}" autocomplete="off" ${entry ? '' : 'autofocus'}></label>
    <div class="pair">
    <label class="field"><span>Amount <b class="calc-result" aria-live="polite"></b></span>
      <input name="amount" type="text" inputmode="decimal" autocomplete="off" maxlength="100" required value="${esc(v.amount)}"></label>
    <label class="field"><span>Currency</span><select name="currency">
      ${[['USD', '$ USD'], ['INR', '₹ INR']].map(([c, name]) => `<option value="${c}" ${v.currency === c ? 'selected' : ''}>${name}</option>`).join('')}</select></label>
    </div>
    ${CALC_OPS}
    <label class="field"><span>Date</span><input name="date" type="date" required value="${esc(v.date)}"></label>
    <div class="pair">${pick('category', 'Asset Category')}${pick('main', 'Asset Main Category')}</div>
    <label class="field"><span>Notes</span><textarea name="notes" rows="3" maxlength="1000" placeholder="Optional">${esc(v.notes)}</textarea></label>
    <div class="actions">
      ${entry ? '<button type="button" class="btn danger" data-sact="delete">Delete</button>' : ''}
      <button type="button" class="btn" data-sact="cancel">Cancel</button>
      <button type="submit" class="btn primary">Save</button>
    </div></form>`, {
    cancel: closeSheet,
    op: insertOp,
    input: (el) => { if (el.name === 'amount') showCalc(el); },
    change: (el) => { if (el.name === 'amount') settleCalc(el); },
    delete: () => {
      if (!confirm(`Delete “${entry.title}”?`)) return;
      state.vault = state.vault.filter((r) => r.id !== entry.id);
      save(); closeSheet(); refreshAssets(); toast('Deleted');
    },
    submit: async (form) => {
      const btn = form.querySelector('[type=submit]');
      if (btn.disabled || !assets) return;
      const text = (name) => form[name].value.trim();
      const amount = L.calcAmount(form.amount.value);
      if (!text('title')) return toast('Enter a title');
      if (!Number.isFinite(amount)) { form.amount.focus(); return toast('Check the amount'); }
      btn.disabled = true;
      const id = entry?.id ?? L.uid();
      const rec = await sealEntry(assets.session, id, {
        date: form.date.value, title: text('title'), amount, currency: form.currency.value, notes: text('notes'), category: text('category'), main: text('main'),
        createdAt: entry?.createdAt ?? Date.now(),
      });
      const i = state.vault.findIndex((r) => r.id === id);
      if (i >= 0) state.vault[i] = rec; else state.vault.push(rec);
      save();
      if (form.isConnected) closeSheet();
      assetDraft = null;
      refreshAssets(); toast('Saved');
    },
  });
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden && assets) { ui.tab = 'settings'; render(); }
});

// The way in: hold the Settings tab for 5 seconds, or tap it 5 times within 4 seconds.
let holdTimer = null;
let held = false;
let settingsTaps = [];
const settingsTab = $('[data-tab=settings]');
settingsTab.addEventListener('pointerdown', () => {
  held = false;
  clearTimeout(holdTimer);
  holdTimer = setTimeout(() => { held = true; askAssets(); }, 5000);
});
['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => settingsTab.addEventListener(ev, () => clearTimeout(holdTimer)));
settingsTab.addEventListener('contextmenu', (e) => e.preventDefault());
settingsTab.addEventListener('click', () => {
  if (held) { held = false; return; }
  const now = Date.now();
  settingsTaps = [...settingsTaps.filter((t) => now - t < 4000), now];
  if (settingsTaps.length >= 5) { settingsTaps = []; setTimeout(askAssets); }
});

// ---------- Uploaded transactions (bank statements) ----------

const pendingUploads = () => state.uploads.filter((u) => u.status === 'pending')
  .sort((a, b) => b.date.localeCompare(a.date) || (b.uploadedAt ?? 0) - (a.uploadedAt ?? 0) || (a.row ?? 0) - (b.row ?? 0));

function renderUploaded() {
  const list = pendingUploads();
  const sum = (type) => list.filter((u) => u.type === type).reduce((n, u) => n + u.amount, 0);
  return `
  <header class="bar">
    ${list.length ? '<button class="link danger-link" data-act="up-delete-all">Delete all</button>' : '<span></span>'}
    <h1 class="title">Uploaded</h1>
    <button class="link" data-act="upload-stmt">Upload</button>
  </header>
  ${list.length ? `<div class="up-summary">${[`${list.length} to review`, sum('expense') ? `<span class="neg">${money(sum('expense'))}</span> spent` : '',
    sum('income') ? `<span class="pos">${money(sum('income'))}</span> received` : ''].filter(Boolean).join(' · ')}</div>` : ''}
  <ul class="list">${list.length ? list.map(upRow).join('') : `<li class="empty up-empty">
    <p><b>No uploaded transactions</b></p>
    <p>Upload a statement downloaded from your bank or card website. Its transactions wait here for review:
      <b>Move</b> lets you edit one and add it to your transactions, <b>Delete</b> removes it.</p>
    <p>Accepted files: PDF, CSV, Excel (.xlsx), OFX and QFX.</p>
    <button class="btn primary" data-act="upload-stmt">Upload statement</button></li>`}</ul>`;
}

function upRow(u) {
  const dup = possibleDuplicate(u, state.transactions);
  const sub = [L.formatDateLong(u.date), u.source].filter(Boolean).join(' · ');
  return `<li class="up-row">
    <div class="up-main">
      <span class="row-main"><span class="row-title">${esc(u.description || '(no description)')}</span>
        <span class="row-sub">${esc(sub)}</span>
        ${dup ? `<span class="up-warn">⚠ Possible duplicate of “${esc(dup.note || catById(dup.categoryId)?.name || 'a transaction')}” on ${esc(L.formatDateLong(dup.date))}</span>` : ''}</span>
      <span class="row-amount ${u.type === 'income' ? 'pos' : 'neg'}">${u.type === 'income' ? '+' : '−'}${money(u.amount)}</span>
    </div>
    <div class="up-actions">
      <button class="btn small danger" data-act="up-delete" data-id="${esc(u.id)}">Delete</button>
      <button class="btn small primary" data-act="up-move" data-id="${esc(u.id)}">Move</button>
    </div>
  </li>`;
}

function moveUpload(id) {
  const u = state.uploads.find((x) => x.id === id && x.status === 'pending');
  if (!u) return;
  openTxForm(null, u.type, {
    draft: suggestDraft(u, state),
    title: 'Move to Transactions',
    submitLabel: 'Move to Original Transactions',
    yearButtons: true,
    savedToast: 'Moved to your transactions',
    onSaved: (txId) => {
      const live = state.uploads.find((x) => x.id === id);
      if (live) { live.status = 'moved'; live.transactionId = txId; }
    },
  });
}

$('#stmt-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let parse;
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
      const rows = await readXlsx(bytes);
      parse = (o) => statementFromRows(rows, o);
    } else if (/\.xls$/i.test(file.name) || (bytes[0] === 0xd0 && bytes[1] === 0xcf)) {
      throw new Error('Old .xls files are not supported. Download the statement as CSV, or save it in Excel as .xlsx.');
    } else if (/\.pdf$/i.test(file.name) || (bytes[0] === 0x25 && bytes[1] === 0x50)) {
      const pages = await readPdfPages(bytes);
      if (!pages) return;
      parse = (o) => statementFromPdf(pages, o);
    } else {
      const text = new TextDecoder().decode(bytes);
      if (isOFX(text)) { const res = parseOFX(text); parse = () => res; } else { const rows = parseCSV(text); parse = (o) => statementFromRows(rows, o); }
    }
    openUploadPreview(file.name, parse);
  } catch (err) {
    openSheet(`<div class="form"><h2>Can't read this statement</h2><p class="sheet-text">${esc(err.message || 'The file could not be read.')}</p>
      <div class="actions"><button class="btn primary" data-sact="cancel">OK</button></div></div>`, { cancel: closeSheet });
  }
});

// PDF statements are read on this device with pdf.js. A password, if the PDF has one, only opens the file and is not kept.
async function readPdfPages(bytes) {
  let password;
  for (;;) {
    openSheet('<div class="form"><h2>Reading statement…</h2><p class="sheet-text">Reading the PDF on this device.</p></div>');
    try {
      return await pdfTextItems(bytes, password);
    } catch (err) {
      if (!(err instanceof PdfPasswordError)) throw err;
      password = await askPdfPassword(err.wrong);
      if (password == null) { closeSheet(); return null; }
    }
  }
}

function askPdfPassword(wrong) {
  return new Promise((resolve) => {
    openSheet(`<form class="form" autocomplete="off"><h2>PDF password</h2>
      <p class="sheet-text">${wrong ? 'That password is not right. Try again.'
    : 'This statement is protected with a password. It is used only to open the file on this device and is not saved.'}</p>
      <label class="field"><span>Password</span><input type="password" name="pdfpw" autocomplete="off" autofocus></label>
      <div class="actions"><button type="button" class="btn" data-sact="cancel">Cancel</button>
        <button type="submit" class="btn primary">Open</button></div></form>`, {
      cancel: () => resolve(null),
      submit: (form) => resolve(form.elements.pdfpw.value),
    });
  });
}

/** Copy: the form opens with the same details dated one month later; nothing is saved until Save. */
/** Settings → Delete transactions: all of them or only those after a date, never ones marked "No". */
function openDeleteTx() {
  if (!state.transactions.length) return toast('There are no transactions to delete');
  const kept = state.transactions.filter((t) => t.keep).length;
  let mode = 'all';
  let after = '';
  const plural = (n) => `${n} transaction${n === 1 ? '' : 's'}`;
  openSheet(`<form class="form" id="deltx-form"><h2>Delete transactions</h2>
    <div class="seg full" role="radiogroup" aria-label="Which transactions">
      <label><input type="radio" name="mode" value="all" checked><span>All</span></label>
      <label><input type="radio" name="mode" value="after"><span>After a date</span></label>
    </div>
    <label class="field" id="deltx-date" hidden><span>Delete transactions dated after</span>
      <input type="date" name="after"><small class="field-hint">Transactions on this date or before it are kept.</small></label>
    <p class="sheet-text deltx-note">Categories, main categories, shops, pay methods, Note Rules, settings and uploaded
      statement lines are kept.${kept ? ` <b>${plural(kept)}</b> set to “Delete with Delete transactions: No” (🔒) ${kept === 1 ? 'is' : 'are'} kept too.` : ''}
      Download a backup first if you may want them back.</p>
    <p class="sheet-text"><b id="deltx-count"></b></p>
    <div class="actions">
      <button type="button" class="btn" data-sact="cancel">Cancel</button>
      <button type="submit" class="btn primary danger-btn" id="deltx-go">Delete</button>
    </div></form>`, {
    cancel: closeSheet,
    change: (el) => {
      if (el.name === 'mode') { mode = el.value; $('#deltx-date').hidden = mode !== 'after'; }
      if (el.name === 'after') after = el.value;
      update();
    },
    input: (el) => { if (el.name === 'after') { after = el.value; update(); } },
    submit: () => {
      if (mode === 'after' && !after) return toast('Choose the date');
      const doomed = L.bulkDeleteTargets(state.transactions, { after: mode === 'after' ? after : '' });
      if (!doomed.length) return toast('Nothing to delete');
      const when = mode === 'after' ? ` dated after ${L.formatDateLong(after)}` : '';
      if (!confirm(`Delete ${plural(doomed.length)}${when}?${Sync.isEnabled() ? ' This also deletes them on your other synced devices.' : ''} This cannot be undone unless you have a backup.`)) return;
      const gone = new Set(doomed.map((t) => t.id));
      state.transactions = state.transactions.filter((t) => !gone.has(t.id));
      ui.categoryId = null; ui.mainCategoryId = null;
      closeSheet(); save(); render(); toast(`${plural(doomed.length)} deleted`);
    },
  });
  function update() {
    const n = mode === 'after' && !after ? 0 : L.bulkDeleteTargets(state.transactions, { after: mode === 'after' ? after : '' }).length;
    $('#deltx-count').textContent = mode === 'after' && !after ? 'Choose a date.'
      : n ? `This deletes ${plural(n)}.` : 'Nothing to delete.';
    $('#deltx-go').disabled = !n;
    $('#deltx-go').textContent = n ? `Delete ${n}` : 'Delete';
  }
  update();
}

function copyTx(id) {
  const src = state.transactions.find((t) => t.id === id);
  if (!src) return;
  const { id: _id, createdAt, updatedAt, importedFrom, accountId, ...fields } = src;
  openTxForm(null, src.type, {
    draft: { ...fields, date: L.addMonths(src.date, 1) },
    title: `Copy ${src.type === 'income' ? 'Income' : 'Expense'}`,
    submitLabel: 'Save copy',
    savedToast: `Copied to ${L.formatDateLong(L.addMonths(src.date, 1))}`,
  });
}

// ---------- Note rules ----------

function ruleSummary(r) {
  const cat = catById(r.categoryId);
  const parts = [cat && `${cat.icon} ${cat.name}`, ...LIST_KEYS.map((k) => itemById(k, r[LISTS[k].field])?.name)].filter(Boolean);
  return parts.join(' · ') || 'Nothing to fill in';
}

function renderRules() {
  const rules = [...state.rules].sort((a, b) => a.text.localeCompare(b.text));
  return `
  <header class="bar">
    <button class="link" data-act="rules-back">‹ Settings</button>
    <h1 class="title">Note Rules</h1>
    <button class="link plus" data-act="rule-add" aria-label="Add rule">+</button>
  </header>
  <p class="page-text">When a note contains a rule's text, its values are filled in: while you type a note, and when you
    <b>Move</b> an uploaded statement line. Capital letters don't matter. If more than one rule matches, the longest
    text wins, so “Costco Gas” beats “Costco”. You can still change the values before saving.
    One rule can hold several texts separated by commas, e.g. <b>Moto, QT, Exxon, Costco Gas</b>.</p>
  <div class="rules-tools">
    <button class="btn small" data-act="rules-import">Import</button>
    <button class="btn small" data-act="rules-export" ${rules.length ? '' : 'disabled'}>Export (Excel)</button>
  </div>
  <ul class="list">${rules.length ? rules.map((r) => `<li class="rule-row">
    <button class="row-main" data-act="rule-edit" data-id="${esc(r.id)}" aria-label="Edit the rule for ${esc(r.text)}">
      <span class="row-title">${esc(quoteTexts(r.text))}</span><span class="row-sub">${esc(ruleSummary(r))}</span></button>
    <button class="mini danger" data-act="rule-del" data-id="${esc(r.id)}" aria-label="Delete the rule for ${esc(r.text)}">✕</button>
  </li>`).join('') : `<li class="empty up-empty">
    <p><b>No rules yet</b></p>
    <p>Add a rule like “Costco Whse” → Shopping, Home, Costco. Or import rules from an Excel or CSV file
      with the columns Note contains, Category, Main Category, Shop and Pay Method.</p>
    <button class="btn primary" data-act="rule-add">Add rule</button></li>`}</ul>`;
}

function showRules() {
  ui.tab = 'rules';
  render();
  $('#screen').scrollTop = 0;
}

function deleteRule(id) {
  const r = state.rules.find((x) => x.id === id);
  if (!r || !confirm(`Delete the rule for ${quoteTexts(r.text)}?`)) return;
  state.rules = state.rules.filter((x) => x.id !== r.id);
  save(); render(); toast('Rule deleted');
}

$('#rules-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const fail = (msg) => openSheet(`<div class="form"><h2>Can't import these rules</h2><p class="sheet-text">${esc(msg)}</p>
    <div class="actions"><button class="btn primary" data-sact="cancel">OK</button></div></div>`, { cancel: closeSheet });
  let plan;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let rows;
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) rows = await readXlsx(bytes, 'Rules');
    else if (/\.xls$/i.test(file.name) || (bytes[0] === 0xd0 && bytes[1] === 0xcf)) {
      throw new Error('Old .xls files are not supported. In Excel, use File → Save As → Excel Workbook (.xlsx), then import that.');
    } else rows = parseCSV(new TextDecoder().decode(bytes));
    plan = planRuleImport(rows, state);
  } catch (err) {
    return fail(err.message || 'The file could not be read.');
  }
  if (plan.error) return fail(plan.error);
  const lines = [
    plan.add.length && `<li><b>${plan.add.length}</b> new rule${plan.add.length === 1 ? '' : 's'}</li>`,
    plan.update.length && `<li><b>${plan.update.length}</b> existing rule${plan.update.length === 1 ? '' : 's'} updated (same text)</li>`,
    plan.unchanged && `<li>${plan.unchanged} already the same: left as they are</li>`,
    plan.combined && `<li>${plan.combined} rule${plan.combined === 1 ? '' : 's'} combined into others (same texts)</li>`,
    plan.skipped && `<li>${plan.skipped} row${plan.skipped === 1 ? '' : 's'} skipped (no text, or nothing to fill in)</li>`,
    ...Object.entries(plan.newItems).map(([list, names]) => `<li>New ${esc(RULE_LIST_LABELS[list])}: ${esc(names.join(', '))}</li>`),
  ].filter(Boolean);
  const count = plan.add.length + plan.update.length;
  openSheet(`<div class="form"><h2>Import Note Rules</h2>
    <p class="sheet-text">From <b>${esc(file.name)}</b>:</p><ul class="sheet-list">${lines.join('') || '<li>No rules found</li>'}</ul>
    <p class="sheet-text">Your other rules stay as they are.</p>
    <div class="actions"><button class="btn" data-sact="cancel">Cancel</button>
      <button class="btn primary" data-sact="go" ${count ? '' : 'disabled'}>${count ? `Import ${count} rule${count === 1 ? '' : 's'}` : 'Nothing to import'}</button></div></div>`, {
    cancel: closeSheet,
    go: () => {
      const n = applyRuleImport(state, plan, L.uid);
      closeSheet(); save(); render(); toast(`${n} rule${n === 1 ? '' : 's'} imported`);
    },
  });
});

function openRuleForm(rule) {
  const select = (name, label, list, value, hint = '') => `<label class="field"><span>${label}</span><select name="${name}">
      <option value="">Don't change</option>
      ${list.map((o) => `<option value="${esc(o.id)}" ${o.id === value ? 'selected' : ''}>${esc(`${o.icon ?? ''} ${o.name}`.trim())}</option>`).join('')}
    </select>${hint ? `<small class="field-hint">${hint}</small>` : ''}</label>`;
  openSheet(`<form class="form" id="rule-form" autocomplete="off"><h2>${rule ? 'Edit' : 'New'} Note Rule</h2>
    <label class="field"><span>When the note contains</span>
      <input name="text" maxlength="300" required value="${esc(rule?.text ?? '')}" placeholder="e.g. Costco Whse" ${rule ? '' : 'autofocus'}>
      <small class="field-hint">For several texts, separate them with commas: Moto, QT, Exxon, Costco Gas</small></label>
    ${select('categoryId', 'Category', state.categories, rule?.categoryId)}
    ${select('mainCategoryId', 'Main Category', state.mainCategories, rule?.mainCategoryId, 'Left as Don\'t change, the category\'s default main category is used.')}
    ${select('shopId', 'Shop', state.shops, rule?.shopId)}
    ${select('payMethodId', 'Pay Method', state.payMethods, rule?.payMethodId)}
    <div class="actions">
      <button type="button" class="btn" data-sact="back">Cancel</button>
      <button type="submit" class="btn primary">Save</button>
    </div></form>`, {
    back: closeSheet,
    submit: (form) => {
      const fd = new FormData(form);
      const texts = L.ruleTexts(fd.get('text'));
      if (!texts.length) return toast('Enter the text to look for');
      const rec = { text: texts.join(', ') };
      for (const k of ['categoryId', 'mainCategoryId', 'shopId', 'payMethodId']) rec[k] = String(fd.get(k) || '') || null;
      if (!rec.categoryId && !rec.mainCategoryId && !rec.shopId && !rec.payMethodId) return toast('Choose at least one value to fill in');
      // Texts already in other rules move into this one: that is how rules are combined.
      const id = rule?.id ?? L.uid();
      const res = L.absorbRules(state.rules, id, texts);
      const others = [...res.removed, ...res.trimmed];
      if (others.length && !confirm(`Combine? ${others.map((r) => quoteTexts(r.text)).join('; ')} ${others.length === 1 ? 'is a separate rule' : 'are separate rules'} with some of these texts. They move into this rule${res.removed.length ? `, and ${res.removed.length === 1 ? 'that rule is' : `${res.removed.length} rules are`} deleted` : ''}.`)) return;
      state.rules = res.rules;
      const live = state.rules.find((r) => r.id === id);
      if (live) Object.assign(live, rec);
      else state.rules.push({ id, ...rec });
      closeSheet(); save(); render();
      toast(res.removed.length ? `Rule saved: ${res.removed.length} combined into it` : 'Rule saved');
    },
  });
}

/** Fills the open transaction form from a rule: only the values the rule sets. */
function applyRule(form, rule) {
  const set = (name, value) => {
    const sel = form.elements[name];
    if (value && sel && [...sel.options].some((o) => o.value === value)) sel.value = value;
  };
  set('categoryId', rule.categoryId);
  set('mainCategoryId', rule.mainCategoryId || (rule.categoryId ? defaultMainFor(rule.categoryId) : ''));
  set('shopId', rule.shopId);
  set('payMethodId', rule.payMethodId);
}

function openUploadPreview(fileName, parse) {
  // reupload: lines uploaded before (moved or deleted) are skipped unless the user chooses to upload them again.
  const opts = { dayFirst: false, negativeIs: undefined, payMethodId: payMethodFromName(fileName, state.payMethods), reupload: false };
  const show = () => {
    const res = parse(opts);
    if (res.error) {
      openSheet(`<div class="form"><h2>Can't read this statement</h2><p class="sheet-text">${esc(res.error)}</p>
        <div class="actions"><button class="btn primary" data-sact="cancel">OK</button></div></div>`, { cancel: closeSheet });
      return;
    }
    if (opts.negativeIs === undefined && res.negativeIs) opts.negativeIs = res.negativeIs;
    const split = splitNewUploads(res.items, state.uploads);
    const { duplicates } = split;
    // Upload again brings back lines that were moved or deleted, but not ones still waiting on Uploaded.
    const fresh = opts.reupload ? splitNewUploads(res.items, state.uploads.filter((u) => u.status === 'pending')).fresh : split.fresh;
    const exp = fresh.filter((i) => i.type === 'expense');
    const inc = fresh.filter((i) => i.type === 'income');
    const total = (l) => money(l.reduce((n, i) => n + i.amount, 0));
    const dates = fresh.map((i) => i.date).sort();
    const them = duplicates === 1 ? 'it' : 'them';
    const plural = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
    const select = (name, label, options, value) => `<label class="field"><span>${label}</span><select name="${name}">
      ${options.map(([v, l]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
    openSheet(`<div class="form" id="upload-preview">
      <h2>Upload statement</h2>
      <p class="sheet-text file-name">${esc(fileName)}</p>
      <ul class="import-summary">
        <li class="${fresh.length ? 'ok' : 'bad'}">${fresh.length
    ? `<b>${plural(fresh.length, 'transaction')} found:</b> ${exp.length} spent (${total(exp)}), ${inc.length} received (${total(inc)})
          <br><small>${esc(L.formatDateLong(dates[0]))} to ${esc(L.formatDateLong(dates[dates.length - 1]))}</small>`
    : 'No new transactions in this file.'}</li>
        ${res.skipped ? `<li><small>${plural(res.skipped, 'line')} that are not transactions (totals, balances, headings) were ignored.</small></li>` : ''}
      </ul>
      ${duplicates ? `${select('reupload', `${plural(duplicates, 'transaction')} in this file ${duplicates === 1 ? 'was' : 'were'} uploaded before. What should happen to ${them}?`,
    [['0', `Ignore: skip ${them}`], ['1', `Upload again: add ${them} to Uploaded`]], opts.reupload ? '1' : '0')}
        ${opts.reupload ? '<p class="field-hint up-hint">Lines you already moved may now be in your transactions twice: Uploaded marks possible duplicates so you can delete them.</p>' : ''}` : ''}
      ${res.signed ? select('negativeIs', 'In this file, negative amounts are:', [['expense', 'Money spent (most bank accounts)'], ['income', 'Money received (some credit cards)']], opts.negativeIs) : ''}
      ${res.ambiguousDates || opts.dayFirst ? select('dayFirst', `${plural(res.ambiguousDates, 'date')} could be read either way. Dates in this file are:`,
    [['0', 'Month first (MM/DD/YYYY)'], ['1', 'Day first (DD/MM/YYYY)']], opts.dayFirst ? '1' : '0') : ''}
      ${state.payMethods.length ? select('payMethodId', 'Pay method (optional; picked from the file name when it names one)', [['', 'None'], ...state.payMethods.map((p) => [p.id, p.name])], opts.payMethodId) : ''}
      <div class="actions">
        <button type="button" class="btn" data-sact="cancel">Cancel</button>
        <button type="button" class="btn primary" data-sact="go" ${fresh.length ? '' : 'disabled'}>${fresh.length ? `Add ${fresh.length} to Uploaded` : 'Nothing new to add'}</button>
      </div></div>`, {
      cancel: closeSheet,
      change: (el) => {
        if (el.name === 'dayFirst') opts.dayFirst = el.value === '1';
        else if (el.name === 'reupload') opts.reupload = el.value === '1';
        else if (el.name in opts) opts[el.name] = el.value;
        show();
      },
      go: () => {
        const now = Date.now();
        fresh.forEach((it) => state.uploads.push({
          id: L.uid(), status: 'pending', date: it.date, amount: it.amount, type: it.type, description: it.description,
          bankCategory: it.bankCategory || '', source: fileName, uploadedAt: now, row: it.row,
          payMethodId: opts.payMethodId || null,
        }));
        save(); closeSheet();
        ui.tab = 'uploaded';
        render();
        toast(`${plural(fresh.length, 'transaction')} added to Uploaded`);
      },
    });
  };
  show();
}

// ---------- Import / export ----------

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const fileLabel = () => range().label.replace(/[^\w-]+/g, '-');

/** The transactions currently shown on the Transactions tab, in display order. */
function viewTxns() {
  return L.sortTransactions(filteredTxns(), ui.sort);
}

function downloadSample() {
  download('arul-spending-sample.xlsx', buildXlsx(workbookSheets(state, [], { sample: true })), XLSX_TYPE);
  toast('Sample Excel downloaded');
}

function openFiles() {
  const choice = (act, title, sub) => `<button class="choice" data-sact="${act}"><span><b>${title}</b><br><small>${sub}</small></span><span aria-hidden="true">›</span></button>`;
  openSheet(`<div class="form"><h2>Import / Export</h2><div class="choices">
    ${choice('statement', 'Upload bank statement', 'Read a statement into Uploaded, to review before adding')}
    ${choice('import', 'Import filled-in Excel or CSV', 'Adds rows straight to your transactions (use the sample layout)')}
    ${choice('sample', 'Download sample Excel', 'A template with dropdowns for your categories and lists')}
    ${choice('xlsx', 'Export this view to Excel', `${esc(range().label)}, with the current filters`)}
    ${choice('csv', 'Export this view to CSV', 'For other apps and spreadsheets')}
    </div><div class="actions"><button class="btn" data-sact="cancel">Close</button></div></div>`, {
    cancel: closeSheet,
    import: () => { closeSheet(); $('#tx-file').click(); },
    statement: () => { closeSheet(); $('#stmt-file').click(); },
    sample: () => { closeSheet(); downloadSample(); },
    xlsx: () => { closeSheet(); actions['export-xlsx'](); },
    csv: () => { closeSheet(); actions['export-csv'](); },
  });
}

$('#tx-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
    let rows;
    if (isZip) rows = await readXlsx(bytes);
    else if (/\.xls$/i.test(file.name) || (bytes[0] === 0xd0 && bytes[1] === 0xcf)) {
      throw new Error('Old .xls files are not supported. In Excel, use File → Save As → Excel Workbook (.xlsx), then import that.');
    } else rows = parseCSV(new TextDecoder().decode(bytes));
    openImportPreview(file.name, rows);
  } catch (err) {
    openSheet(`<div class="form"><h2>Can't read this file</h2><p class="sheet-text">${esc(err.message || 'The file could not be read.')}</p>
      <div class="actions"><button class="btn primary" data-sact="cancel">OK</button></div></div>`, { cancel: closeSheet });
  }
});

function openImportPreview(fileName, rows) {
  const opts = { createMissing: true, skipDuplicates: true, dayFirst: false };
  const show = () => {
    const plan = planImport(rows, state, opts);
    if (plan.error) {
      openSheet(`<div class="form"><h2>Can't import this file</h2><p class="sheet-text">${esc(plan.error)}</p>
        <div class="actions"><button class="btn" data-sact="sample">Download sample Excel</button><button class="btn primary" data-sact="cancel">OK</button></div></div>`,
      { cancel: closeSheet, sample: () => { closeSheet(); downloadSample(); } });
      return;
    }
    const t = plan.totals;
    const n = plan.rows.length;
    const plural = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;
    const newList = Object.entries(plan.newItems).filter(([, v]) => v.length)
      .map(([k, v]) => `<li><b>${NEW_ITEM_LABELS[k]}:</b> ${esc(v.map((x) => x.name).join(', '))}</li>`).join('');
    const errs = plan.errors;
    openSheet(`<div class="form" id="import-preview">
      <h2>Import preview</h2>
      <p class="sheet-text file-name">${esc(fileName)}</p>
      <ul class="import-summary">
        <li class="${n ? 'ok' : 'bad'}">${n ? `<b>${plural(n, 'transaction')} ready:</b> ${plural(t.expenseCount, 'expense')} (${money(t.expense)}), ${t.incomeCount} income (${money(t.income)})`
    : 'No transactions to import.'}${plan.dateRange ? `<br><small>${esc(L.formatDateLong(plan.dateRange[0]))} to ${esc(L.formatDateLong(plan.dateRange[1]))}</small>` : ''}</li>
        ${plan.duplicates ? `<li>${plural(plan.duplicates, 'row')} already in the app ${opts.skipDuplicates ? 'will be skipped' : 'will be added again'}.</li>` : ''}
        ${errs.length ? `<li class="bad"><b>${plural(errs.length, 'row')} can't be imported:</b><ul>${errs.slice(0, 6).map((x) => `<li>${esc(x)}</li>`).join('')}${errs.length > 6 ? `<li>…and ${errs.length - 6} more</li>` : ''}</ul></li>` : ''}
        ${newList ? `<li><b>${opts.createMissing ? 'New values to add:' : 'Not found (left empty):'}</b><ul>${newList}</ul></li>` : ''}
      </ul>
      <label class="check"><input type="checkbox" name="createMissing" ${opts.createMissing ? 'checked' : ''}> Add missing categories and list values</label>
      <label class="check"><input type="checkbox" name="skipDuplicates" ${opts.skipDuplicates ? 'checked' : ''}> Skip rows already in the app</label>
      ${plan.ambiguousDates || opts.dayFirst ? `<label class="field"><span>${plural(plan.ambiguousDates, 'text date')} could be read either way. Dates in this file are:</span>
        <select name="dayFirst"><option value="0">Month first (MM/DD/YYYY)</option><option value="1" ${opts.dayFirst ? 'selected' : ''}>Day first (DD/MM/YYYY)</option></select></label>` : ''}
      <div class="actions">
        <button type="button" class="btn" data-sact="cancel">Cancel</button>
        <button type="button" class="btn primary" data-sact="go" ${n ? '' : 'disabled'}>Import ${n || ''}</button>
      </div></div>`, {
      cancel: closeSheet,
      change: (el) => {
        if (el.name === 'dayFirst') opts.dayFirst = el.value === '1';
        else if (el.name in opts) opts[el.name] = el.checked;
        show();
      },
      go: () => {
        const added = applyImport(state, plan, L.uid);
        save(); closeSheet(); render();
        toast(`Imported ${plural(added, 'transaction')}`);
      },
    });
  };
  show();
}

// ---------- Sync ----------

function ago(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ts).toLocaleDateString();
}

function syncLabel() {
  const c = Sync.getConfig();
  if (!c?.token) return 'Off';
  if (Sync.status.value === 'syncing') return 'Syncing…';
  if (c.error) return 'Error';
  return c.lastSync ? `On · ${ago(c.lastSync)}` : 'On';
}

function syncDetail() {
  const c = Sync.getConfig();
  if (!c?.token) return '';
  if (Sync.status.value === 'syncing') return 'Syncing…';
  if (c.error) return `Last attempt failed: ${c.error}`;
  return c.lastSync ? `Last synced ${ago(c.lastSync)}.` : 'Not synced yet.';
}

let lastSyncError = '';
function onSyncStatus(value, error) {
  if (value === 'error' && error?.message !== lastSyncError) toast(`Sync: ${error.message}`);
  lastSyncError = value === 'error' ? error?.message : '';
  const detail = $('#sync-detail');
  if (detail) detail.textContent = syncDetail();
  if (ui.tab === 'settings') render();
}

function openSync() {
  if (Sync.isEnabled()) {
    const c = Sync.getConfig();
    openSheet(`<div class="form">
      <h2>GitHub Sync</h2>
      <p class="sheet-text">Sync is on for this device. Your data is encrypted with your password before it is saved
        to a secret Gist in your GitHub account.</p>
      <p class="sheet-text" id="sync-detail" role="status">${esc(syncDetail())}</p>
      ${c.gistId ? `<p class="sheet-text"><a href="https://gist.github.com/${esc(c.gistId)}" target="_blank" rel="noopener">View the encrypted Gist on GitHub</a></p>` : ''}
      <div class="actions">
        <button type="button" class="btn danger" data-sact="disconnect">Disconnect</button>
        <button type="button" class="btn" data-sact="cancel">Close</button>
        <button type="button" class="btn primary" data-sact="now">Sync now</button>
      </div></div>`, {
      cancel: closeSheet,
      now: () => Sync.syncNow().then(() => toast('Synced')).catch(() => {}),
      disconnect: () => {
        if (!confirm('Turn off sync on this device? Your data stays here and in the Gist; other devices keep syncing.')) return;
        Sync.disconnect(); closeSheet(); render(); toast('Sync turned off on this device');
      },
    });
    return;
  }
  openSheet(`<form class="form" id="sync-form" autocomplete="off">
    <h2>Sync with GitHub</h2>
    <p class="sheet-text">See the same data on your laptop and phone. It is saved, encrypted with your password,
      to a secret Gist in your GitHub account. Set this up once on each device.</p>
    <ol class="steps">
      <li><a href="https://github.com/settings/tokens/new?scopes=gist&amp;description=Arul%20Spending%20sync" target="_blank" rel="noopener">Create a GitHub token</a>
        (classic). Tick only <b>gist</b>, choose an expiry, click <b>Generate token</b> and copy it.</li>
      <li>Paste it below with your app username and password. Use the same token on each device, or make one per device.</li>
    </ol>
    <label class="field"><span>GitHub token</span><input name="token" type="password" required autocomplete="off" spellcheck="false" placeholder="ghp_…"></label>
    <label class="field"><span>App username</span><input name="username" required autocomplete="username" autocapitalize="none" spellcheck="false"></label>
    <label class="field"><span>App password</span><input name="password" type="password" required autocomplete="current-password"></label>
    <p class="login-error" role="alert"></p>
    <div class="actions">
      <button type="button" class="btn" data-sact="cancel">Cancel</button>
      <button type="submit" class="btn primary">Connect</button>
    </div>
  </form>`, {
    cancel: closeSheet,
    submit: async (form) => {
      const err = form.querySelector('.login-error');
      const btn = form.querySelector('[type=submit]');
      err.textContent = '';
      btn.disabled = true;
      btn.textContent = 'Connecting…';
      try {
        const fd = new FormData(form);
        const result = await Sync.connect({
          token: fd.get('token'), username: String(fd.get('username')), password: String(fd.get('password')), verify: verifyCredentials,
        });
        closeSheet();
        if (result.remote && state.transactions.length) chooseSyncStart(result);
        else startSync(result, result.remote ? 'replace' : 'upload');
      } catch (e) {
        err.textContent = e.message || 'Could not connect.';
        btn.disabled = false;
        btn.textContent = 'Connect';
      }
    },
  });
}

function chooseSyncStart(result) {
  const n = result.remote.transactions?.length ?? 0;
  openSheet(`<div class="form">
    <h2>Synced data found</h2>
    <p class="sheet-text">Your GitHub already has synced data with ${n} transaction${n === 1 ? '' : 's'}, and this device has
      ${state.transactions.length}. What should happen to this device's data?</p>
    <div class="choices">
      <button class="choice" data-sact="merge"><span><b>Merge both</b><br><small>Keep everything from both. Lists with the same name are combined.</small></span></button>
      <button class="choice" data-sact="replace"><span><b>Use the synced data</b><br><small>Replace what is on this device with the synced data.</small></span></button>
    </div>
    <div class="actions"><button class="btn" data-sact="cancel">Cancel</button></div></div>`, {
    cancel: closeSheet,
    merge: () => { closeSheet(); startSync(result, 'merge'); },
    replace: () => {
      if (!confirm('Replace the data on this device with the synced data?')) return;
      closeSheet(); startSync(result, 'replace');
    },
  });
}

function startSync(result, mode) {
  Sync.finishConnect(result);
  if (mode === 'replace') {
    state = normalize({ ...result.remote, vault: keepVault(state.vault, result.remote.vault) });
    persist();
  } else if (mode === 'merge') {
    state = normalize(mergeStates(normalize(remapDuplicates(state, result.remote)), result.remote));
    persist();
  }
  render();
  Sync.syncNow().then(() => toast('Sync is on')).catch(() => {});
}

function openHelp() {
  openSheet(`<div class="form help"><h2>How it works</h2>
    <ul>
      <li><b>Spending</b> sums income and expenses for the selected period. Tap the period at the top to switch between weekly, monthly, quarterly, yearly or all time; use the arrows or swipe to move between periods. <b>Category | Main Category</b> switches the breakdown of income and expenses; tap a row to see its transactions.</li>
      <li>Tap a category on the summary to see its transactions.</li>
      <li><b>Uploaded</b>: upload a bank or card statement (PDF, CSV, Excel, OFX or QFX). Its transactions wait there: <b>Move</b> lets you edit one and add it to your transactions; <b>Delete</b> removes it. Walmart and Costco are recognised as shops.</li>
      <li><b>Transactions → Import/Export</b> adds expenses and income from an Excel or CSV file. Download the sample Excel to see the layout.</li>
      <li><b>Settings → Note Rules</b>: when a note contains a rule's text (e.g. “Costco Whse”), its category, main category, shop and pay method are filled in as you type, and when you Move an uploaded line. The longest matching text wins. One rule can hold several texts separated by commas (Moto, QT, Exxon): saving it combines the separate rules for those texts. Rules can be exported to Excel and imported from Excel or CSV.</li>
      <li>To change the order of categories (and of main categories, shops and pay methods), tap <b>Edit</b> on the <b>Categories</b> tab, then drag ☰ or use ↑ ↓. Dropdowns show the same order.</li>
      <li><b>Settings → Delete transactions</b> removes all transactions, or only those dated after a date you choose (that date and earlier are kept). Your categories, main categories, shops, pay methods, Note Rules and settings stay. A transaction with <b>Delete with “Delete transactions”</b> unticked (No, shown with 🔒) is never removed this way. <b>Erase all data</b> removes everything.</li>
      <li><b>Reports → Compare</b> puts two months or two years side by side, by category, main category, shop or pay method, with the change for each.</li>
      <li>Expenses and income can also have a <b>Main Category</b>, <b>Shop</b> and <b>Pay Method</b>. Manage those lists on the <b>Categories</b> tab, and group reports by them.</li>
      <li><b>+ Expense</b> and <b>+ Income</b> add a transaction; use <b>Comments</b> for any longer details. Tap any transaction to edit or delete it; its <b>Copy to next month</b> button adds the same transaction a month later (you can change it before saving).</li>
      <li>On <b>Transactions</b>, the two dropdowns show only one <b>Main Category</b>, one <b>Category</b>, or both together.</li>
      <li><b>Reports</b> (📊, or turn your phone sideways) show charts and tables by category and cash flow. Switch between Week, Month, Quarter, Year and All at the top of Reports; it does not change the Spending screen.</li>
      <li><b>Settings → Theme</b> changes the colours (Classic, Ocean, Berry, Rainbow, Christmas, Snow, Winter, Summer or Fall; each works with Dark Mode), and <b>Font Size</b> makes the text smaller or larger.</li>
      <li>Turn on <b>Budget Mode</b> in Settings, then give categories a monthly spending budget to track what is left.</li>
      <li>Everything is stored on this device. Turn on <b>Settings → GitHub Sync</b> to see the same data on your other devices, and use <b>Download backup</b> to keep a copy.</li>
    </ul>
    <div class="actions"><button class="btn primary" data-sact="cancel">Got it</button></div></div>`, { cancel: closeSheet });
}

// ---------- Files ----------

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('#import-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data?.transactions) || !Array.isArray(data?.categories)) throw new Error('not a backup');
    if (!confirm(`Replace all current data with this backup (${data.transactions.length} transactions)?${Sync.isEnabled() ? ' Your other synced devices will get this data too.' : ''}`)) return;
    state = normalize({ ...data, vault: keepVault(state.vault, data.vault) });
    save(); render(); toast('Backup restored');
  } catch {
    toast('That file is not a valid backup');
  }
});

function loadSample() {
  const byName = (type, name) => state.categories.find((c) => c.name === name)?.id ?? state.categories[0]?.id ?? null;
  const today = new Date();
  const year = today.getFullYear();
  const named = (list, name) => state[list].find((i) => i.name === name)?.id ?? null;
  const MAIN = {
    Mortgage: 'Housing', Electricity: 'Utilities', Gas: 'Utilities', 'Internet & Mobile': 'Utilities', Insurance: 'Finance',
    Subscriptions: 'Personal', Groceries: 'Food', 'Eating Out': 'Food', Fuel: 'Transport', 'Car Service': 'Transport', Shopping: 'Personal',
  };
  const SHOP = { Groceries: 'Supermarket', Fuel: 'Petrol Station', 'Eating Out': 'Restaurant', Shopping: 'Online', 'Car Service': 'Local Store' };
  const PAY = { Mortgage: 'Bank Transfer', Electricity: 'Bank Transfer', Gas: 'Bank Transfer', Insurance: 'Bank Transfer', Subscriptions: 'Credit Card' };
  const add = (type, cat, amount, d, note = '') => state.transactions.push({
    id: L.uid(), createdAt: Date.now(), type, amount: L.round2(amount), categoryId: byName(type, cat), date: L.toISO(d), note,
    ...(type === 'expense' ? {
      mainCategoryId: named('mainCategories', MAIN[cat]),
      shopId: named('shops', SHOP[cat]),
      payMethodId: named('payMethods', PAY[cat] ?? (Math.random() < 0.5 ? 'Debit Card' : 'Credit Card')),
    } : {}),
  });
  const rand = (lo, hi) => lo + Math.random() * (hi - lo);
  for (let m = 0; m <= today.getMonth(); m++) {
    const day = (n) => new Date(year, m, Math.min(n, new Date(year, m + 1, 0).getDate()));
    add('income', 'Salary', 3600, day(15), 'Monthly salary');
    add('income', 'Salary', 3600, day(28), 'Monthly salary');
    if (m % 3 === 2) add('income', 'Interest', rand(20, 60), day(30));
    add('expense', 'Mortgage', 1850, day(1));
    add('expense', 'Electricity', rand(70, 140), day(5));
    add('expense', 'Gas', rand(30, 110), day(6));
    add('expense', 'Internet & Mobile', 79.99, day(8));
    add('expense', 'Insurance', 98.5, day(10));
    add('expense', 'Subscriptions', 15.99, day(12), 'Streaming');
    for (let w = 0; w < 4; w++) {
      add('expense', 'Groceries', rand(60, 160), day(3 + w * 7));
      add('expense', 'Fuel', rand(35, 60), day(4 + w * 7));
    }
    add('expense', 'Eating Out', rand(25, 90), day(14));
    add('expense', 'Shopping', rand(40, 300), day(20));
    if (m % 4 === 1) add('expense', 'Car Service', rand(150, 450), day(22));
  }
  state.transactions = state.transactions.filter((t) => t.date <= L.toISO(today));
  save(); render(); toast('Sample data added');
}

// ---------- Events ----------

const actions = {
  'pick-period': () => openChoices('Time Period', Object.entries(PERIOD_LABELS).map(([value, label]) => ({ value, label })),
    state.settings.period, (v) => { state.settings.period = v; ui.offset = 0; save(); render(); }),
  prev: () => { shiftPeriod(-1); },
  next: () => { shiftPeriod(1); },
  'rep-period': (el) => {
    if (repPeriod() === el.dataset.v) return;
    state.settings.reportPeriod = el.dataset.v;
    ui.report.offset = 0;
    save(); render();
  },
  help: openHelp,
  reports: () => openReports(),
  back: () => { ui.tab = 'spending'; ui.reportAuto = false; render(); },
  rep: (el) => { ui.report[el.dataset.k] = el.dataset.v; render(); },
  'cmp-unit': (el) => { if (ui.compare.unit !== el.dataset.v) { ui.compare = { unit: el.dataset.v, a: null, b: null }; render(); } },
  'cmp-swap': () => { const { a, b } = ui.compare; ui.compare.a = b; ui.compare.b = a; render(); },
  'toggle-income': () => { ui.showIncome = !ui.showIncome; render(); },
  'toggle-expense': () => { ui.showExpense = !ui.showExpense; render(); },
  drill: (el) => {
    // A Main Category row opens Transactions filtered by that main category; a Category row by that category.
    if (el.dataset.main) { ui.mainCategoryId = el.dataset.id; ui.categoryId = null; } else { ui.categoryId = el.dataset.id; ui.mainCategoryId = null; }
    ui.tab = 'transactions'; render();
  },
  'spend-group': (el) => { if (state.settings.spendingGroup !== el.dataset.v) { state.settings.spendingGroup = el.dataset.v; save(); } render(); },
  'clear-filters': () => { ui.categoryId = null; ui.mainCategoryId = null; ui.search = ''; render(); },
  'add-tx': (el) => openTxForm(null, el.dataset.type),
  'edit-tx': (el) => openTxForm(state.transactions.find((t) => t.id === el.dataset.id)),
  sort: () => openChoices('Sort transactions', Object.entries(SORT_LABELS).map(([value, label]) => ({ value, label })),
    ui.sort, (v) => { ui.sort = v; render(); }),
  files: openFiles,
  'upload-stmt': () => $('#stmt-file').click(),
  rules: showRules,
  'assets-close': () => { ui.tab = 'settings'; render(); },
  'asset-rate': () => { if (assets) openRateForm(); },
  'asset-view': (el) => { ui.assetView = el.dataset.v; render(); },
  'asset-export': exportAssets,
  'asset-clear': () => { clearAssetFilter(); render(); },
  'asset-add': () => openAssetForm(),
  'asset-edit': (el) => { const e = assets?.entries.find((x) => x.id === el.dataset.id); if (e) openAssetForm(e); },
  'rules-back': () => { ui.tab = 'settings'; render(); },
  'rule-add': () => openRuleForm(null),
  'rule-edit': (el) => openRuleForm(state.rules.find((r) => r.id === el.dataset.id)),
  'rule-del': (el) => deleteRule(el.dataset.id),
  'rules-import': () => $('#rules-file').click(),
  'rules-export': () => download(`note-rules-${L.toISO(new Date())}.xlsx`, buildXlsx(rulesSheets(state)), XLSX_TYPE),
  'up-move': (el) => moveUpload(el.dataset.id),
  'up-delete': (el) => {
    const u = state.uploads.find((x) => x.id === el.dataset.id);
    if (!u) return;
    u.status = 'deleted'; // kept (hidden) so uploading the same statement again does not bring it back
    save(); render(); toast('Deleted from Uploaded');
  },
  'up-delete-all': () => {
    const list = pendingUploads();
    if (!confirm(`Delete all ${list.length} uploaded transactions? None of them will be added to your transactions.`)) return;
    list.forEach((u) => { u.status = 'deleted'; });
    save(); render(); toast('Uploaded list cleared');
  },
  'import-tx': () => $('#tx-file').click(),
  'sample-xlsx': downloadSample,
  'export-csv': () => {
    const txns = viewTxns();
    if (!txns.length) return toast('No transactions to export');
    download(`transactions-${fileLabel()}.csv`, L.toCSV(txns, state.categories, state), 'text/csv');
  },
  'export-xlsx': () => {
    const txns = viewTxns();
    if (!txns.length) return toast('No transactions to export');
    download(`transactions-${fileLabel()}.xlsx`, buildXlsx(workbookSheets(state, txns)), XLSX_TYPE);
  },
  'export-all-xlsx': () => {
    if (!state.transactions.length) return toast('No transactions to export');
    download('transactions-all.xlsx', buildXlsx(workbookSheets(state, L.sortTransactions(state.transactions, 'date-asc'))), XLSX_TYPE);
  },
  'list-view': (el) => { ui.listView = el.dataset.v; ui.editCats = false; render(); },
  'add-item': (el) => openItemForm(el.dataset.list, null),
  'edit-item': (el) => openItemForm(el.dataset.list, itemById(el.dataset.list, el.dataset.id)),
  'item-delete': (el) => deleteItem(el.dataset.list, el.dataset.id),
  'item-move': (el) => {
    const list = state[el.dataset.list];
    const i = list.findIndex((x) => x.id === el.dataset.id);
    const j = i + Number(el.dataset.dir);
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    save(); render();
  },
  'sort-items': (el) => {
    state[el.dataset.list].sort((a, b) => a.name.localeCompare(b.name));
    save(); render(); toast('Sorted A–Z');
  },
  'toggle-edit-cats': () => { ui.editCats = !ui.editCats; render(); },
  'add-cat': () => openCatForm(null),
  'edit-cat': (el) => openCatForm(catById(el.dataset.id)),
  'cat-delete': (el) => deleteCategory(el.dataset.id),
  'cat-move': (el) => {
    const same = [...state.categories];
    const i = same.findIndex((c) => c.id === el.dataset.id);
    const j = i + Number(el.dataset.dir);
    if (j < 0 || j >= same.length) return;
    [same[i], same[j]] = [same[j], same[i]];
    state.categories = same;
    save(); render();
  },
  'sort-cats': () => {
    state.categories = [...state.categories].sort((a, b) => a.name.localeCompare(b.name));
    save(); render(); toast('Sorted A–Z');
  },
  logout: () => {
    if (!confirm(`Sign out of this device?${Sync.isEnabled() ? ' Sync will be turned off here too.' : ''}`)) return;
    Sync.disconnect();
    logout();
  },
  sync: openSync,
  'pick-color': () => openChoices('Theme', Object.entries(COLOR_LABELS).map(([value, label]) => ({ value, label })),
    state.settings.colorTheme, (v) => { state.settings.colorTheme = v; save(); render(); }),
  'pick-size': () => openChoices('Font Size', Object.entries(SIZE_LABELS).map(([value, label]) => ({ value, label })),
    state.settings.fontSize, (v) => { state.settings.fontSize = v; save(); render(); }),
  'pick-theme': () => openChoices('Dark Mode', Object.entries(THEME_LABELS).map(([value, label]) => ({ value, label })),
    state.settings.theme, (v) => { state.settings.theme = v; save(); render(); }),
  'pick-font': () => openChoices('Summary Font', Object.entries(FONT_LABELS).map(([value, label]) => ({ value, label })),
    state.settings.summaryFont, (v) => { state.settings.summaryFont = v; save(); render(); }),
  'pick-currency': () => {
    const list = ['$', '£', '€', '₹', '¥', 'A$', 'C$'];
    const opts = list.map((v) => ({ value: v, label: v }));
    if (!list.includes(state.settings.currency)) opts.push({ value: state.settings.currency, label: state.settings.currency });
    opts.push({ value: '__custom', label: 'Custom…' });
    openChoices('Currency Symbol', opts, state.settings.currency, (v) => {
      const sym = v === '__custom' ? (prompt('Currency symbol', state.settings.currency) || '').trim().slice(0, 4) : v;
      if (sym) { state.settings.currency = sym; save(); render(); }
    });
  },
  backup: () => download(`arul-spending-backup-${L.toISO(new Date())}.json`, JSON.stringify(state, null, 2), 'application/json'),
  restore: () => $('#import-file').click(),
  'export-all': () => {
    if (!state.transactions.length) return toast('No transactions to export');
    download('transactions-all.csv', L.toCSV(L.sortTransactions(state.transactions, 'date-asc'), state.categories, state), 'text/csv');
  },
  sample: () => {
    if (state.transactions.length && !confirm('Add sample transactions alongside your existing data?')) return;
    loadSample();
  },
  'delete-tx': () => openDeleteTx(),
  erase: () => {
    if (!confirm(`Erase all transactions, categories, settings and everything else saved in this app?${Sync.isEnabled() ? ' This also erases them on your other synced devices.' : ''} This cannot be undone unless you have a backup.`)) return;
    state = defaultState(); ui.offset = 0; ui.mainCategoryId = null; ui.categoryId = null;
    save(); render(); toast('All data erased');
  },
};

document.addEventListener('click', (e) => {
  if (e.target.closest('#sheet')) return;
  const tab = e.target.closest('[data-tab]');
  if (tab) {
    ui.tab = tab.dataset.tab;
    ui.categoryId = null;
    ui.editCats = false;
    ui.reportAuto = false;
    render();
    $('#screen').scrollTop = 0;
    return;
  }
  const el = e.target.closest('[data-act]');
  if (el && actions[el.dataset.act]) actions[el.dataset.act](el, e);
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'asset-search' && assets) {
    ui.assetFilter.search = e.target.value;
    $('#asset-results').innerHTML = assetResults();
  }
  if (e.target.id !== 'tx-search') return;
  ui.search = e.target.value;
  const res = $('#tx-results');
  if (res) res.innerHTML = txResults();
  // Show or hide "Clear filters" without redrawing the search box.
  const side = $('#screen .subbar .subbar-side');
  const on = ui.mainCategoryId !== null || ui.categoryId !== null || ui.search.trim() !== '';
  if (side) side.innerHTML = on ? '<button class="link small" data-act="clear-filters">Clear filters</button>' : '';
});

document.addEventListener('change', (e) => {
  if (e.target.closest('#sheet')) return;
  const { setting, change } = e.target.dataset;
  if (setting) { state.settings[setting] = e.target.checked; save(); render(); }
  if (change === 'asset-filter' && assets) {
    const { key } = e.target.dataset;
    ui.assetFilter[key] = assetNames(assets.entries, key)[Number(e.target.value)]?.[0] ?? null;
    render();
  }
  if (change === 'main-filter') {
    ui.mainCategoryId = e.target.value === '*' ? null : e.target.value;
    render();
  }
  if (change === 'cat-filter') { ui.categoryId = e.target.value === '*' ? null : e.target.value; render(); }
  if (change === 'cmp-a' || change === 'cmp-b') { ui.compare[change.slice(4)] = e.target.value; render(); }
});

// Drag ☰ to reorder categories and lists (Edit mode on the Categories tab).
let drag = null;
const screenEl = $('#screen');
screenEl.addEventListener('pointerdown', (e) => {
  const handle = e.target.closest('.drag-handle');
  const list = handle?.closest('[data-reorder]');
  if (!list || e.button > 0) return;
  e.preventDefault();
  const row = handle.closest('li');
  drag = { handle, row, list, key: list.dataset.reorder, grab: e.clientY - row.getBoundingClientRect().top, y: e.clientY };
  row.classList.add('dragging');
  document.body.classList.add('is-dragging');
});
function dragTo(y) {
  const { row, list } = drag;
  drag.y = y;
  const rows = [...list.children].filter((li) => li !== row && li.dataset.id);
  const next = rows.find((li) => { const r = li.getBoundingClientRect(); return y < r.top + r.height / 2; });
  const anchor = next ?? rows.at(-1)?.nextSibling ?? null;
  if (anchor !== row && anchor !== row.nextSibling) list.insertBefore(row, anchor);
  row.style.transform = '';
  row.style.transform = `translateY(${y - drag.grab - row.getBoundingClientRect().top}px)`; // follow the finger
}
// Listen on the whole page: moving the row in the list releases any pointer capture.
document.addEventListener('pointermove', (e) => {
  if (!drag) return;
  e.preventDefault();
  dragTo(e.clientY);
  // Near the top or bottom edge, scroll so rows out of view can be reached.
  const box = screenEl.getBoundingClientRect();
  const edge = e.clientY < box.top + 60 ? -1 : e.clientY > box.bottom - 60 ? 1 : 0;
  clearInterval(drag.scroll);
  if (edge) drag.scroll = setInterval(() => { screenEl.scrollTop += edge * 8; dragTo(drag.y); }, 16);
});
function endDrag() {
  if (!drag) return;
  const { row, list, key, scroll } = drag;
  clearInterval(scroll);
  drag = null;
  row.classList.remove('dragging');
  row.style.transform = '';
  document.body.classList.remove('is-dragging');
  const ids = [...list.children].map((li) => li.dataset.id).filter(Boolean);
  const byId = new Map(state[key].map((x) => [x.id, x]));
  const order = [...ids.map((id) => byId.get(id)).filter(Boolean), ...state[key].filter((x) => !ids.includes(x.id))];
  if (order.some((x, i) => x !== state[key][i])) { state[key] = order; save(); }
  render();
}
document.addEventListener('pointerup', endDrag);
document.addEventListener('pointercancel', endDrag);

// Swipe left/right on the summary, list header or report to change period.
let touch = null;
document.addEventListener('touchstart', (e) => {
  touch = e.target.closest('[data-swipe]') && !e.target.closest('.chart-scroll')
    ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
}, { passive: true });
function shiftPeriod(step) {
  if (ui.tab === 'reports') {
    if (repPeriod() === 'all') return;
    ui.report.offset += step;
  } else {
    if (state.settings.period === 'all') return;
    ui.offset += step;
  }
  render();
}

document.addEventListener('touchend', (e) => {
  if (!touch) return;
  const dx = e.changedTouches[0].clientX - touch.x;
  const dy = e.changedTouches[0].clientY - touch.y;
  touch = null;
  if (Math.abs(dx) > 60 && Math.abs(dy) < 40) shiftPeriod(dx < 0 ? 1 : -1);
});

// Turning a phone sideways on the summary opens reports, like a landscape view.
const landscape = window.matchMedia('(orientation: landscape) and (max-height: 520px)');
landscape.addEventListener('change', () => {
  if (landscape.matches && ui.tab === 'spending' && !sheet.open) openReports(true);
  else if (!landscape.matches && ui.reportAuto) { ui.tab = 'spending'; ui.reportAuto = false; render(); }
});

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', render);

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

applyTheme(); // the sign-in screen uses the chosen theme too
requireLogin().then(() => {
  render();
  Sync.init({ getState: () => state, applyRemote: applySynced, onStatus: onSyncStatus });
  if (L.mergeSameNameCategories(state)) { save(); render(); }
  Sync.schedule(0);
});
