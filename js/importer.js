// Importing transactions from spreadsheet rows (Excel or CSV), and building the sample/export workbooks.
// Pure functions: no DOM, so everything here is unit tested.

import { serialToISO } from './xlsx.js';

export const COLUMNS = ['Date', 'Type', 'Amount', 'Category', 'Main Category', 'Shop', 'Pay Method', 'Account', 'Note', 'Comments'];

const HEADERS = {
  date: ['date', 'transaction date', 'txn date', 'posted date'],
  type: ['type', 'transaction type', 'income/expense'],
  amount: ['amount', 'value', 'total', 'amount ($)'],
  category: ['category', 'sub category', 'subcategory'],
  mainCategory: ['main category', 'maincategory', 'main', 'category group', 'group'],
  shop: ['shop', 'store', 'merchant', 'vendor', 'payee'],
  payMethod: ['pay method', 'paymethod', 'payment method', 'payment', 'paid by', 'payment type'],
  account: ['account', 'account name'],
  note: ['note', 'notes', 'description', 'memo', 'details'],
  comments: ['comments', 'comment', 'remarks', 'remark'],
};

// Spreadsheet column -> app list.
const LIST_FIELDS = [
  { col: 'mainCategory', list: 'mainCategories', field: 'mainCategoryId', label: 'Main Categories', icon: '📂' },
  { col: 'shop', list: 'shops', field: 'shopId', label: 'Shops', icon: '🏪' },
  { col: 'payMethod', list: 'payMethods', field: 'payMethodId', label: 'Pay Methods', icon: '💳' },
];
export const NEW_ITEM_LABELS = {
  categories: 'Categories', accounts: 'Accounts', ...Object.fromEntries(LIST_FIELDS.map((f) => [f.list, f.label])),
};

const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n) => String(n).padStart(2, '0');

/** RFC 4180 CSV parser; detects comma, semicolon or tab separators and strips our formula guard. */
export function parseCSV(text) {
  text = text.replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const sep = [',', ';', '\t'].reduce((best, c) => (firstLine.split(c).length > firstLine.split(best).length ? c : best), ',');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map((c) => (/^'[=+\-@]/.test(c) ? c.slice(1) : c)));
}

export function findHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const map = {};
    (rows[i] ?? []).forEach((h, c) => {
      const n = norm(h);
      for (const [key, names] of Object.entries(HEADERS)) if (map[key] == null && names.includes(n)) map[key] = c;
    });
    if (map.date != null && map.amount != null) return { index: i, map };
  }
  return null;
}

export function parseAmount(v) {
  if (typeof v === 'number') return v;
  let s = String(v ?? '').trim();
  if (!s) return NaN;
  const negative = /^\(.*\)$/.test(s) || /^-|-$|^[^\d]*-/.test(s);
  s = s.replace(/[^\d.,]/g, '');
  if (/,\d{1,2}$/.test(s) && !s.includes('.')) s = s.replace(/,/g, '.'); // 12,50 -> 12.50
  else s = s.replace(/,/g, '');
  const n = parseFloat(s);
  return Number.isNaN(n) ? NaN : (negative ? -n : n);
}

function validISO(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
}

/** Returns { iso, ambiguous } or null. Numbers are Excel serial dates. */
export function parseDate(v, dayFirst = false) {
  if (typeof v === 'number') return v > 1 && v < 2958466 ? { iso: serialToISO(v), ambiguous: false } : null;
  let s = String(v ?? '').trim().replace(/^[a-z]+,\s*/i, ''); // drop a leading weekday ("Thu, 31 Dec 2026")
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s) && Number(s) > 20000 && Number(s) < 80000) return { iso: serialToISO(Number(s)), ambiguous: false };
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) { const iso = validISO(+m[1], +m[2], +m[3]); return iso ? { iso, ambiguous: false } : null; }
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/);
  if (m) {
    const a = +m[1]; const b = +m[2]; let y = +m[3];
    if (y < 100) y += 2000;
    let month; let day; let ambiguous = false;
    if (a > 12) { day = a; month = b; } else if (b > 12) { month = a; day = b; } else {
      ambiguous = a !== b;
      if (dayFirst) { day = a; month = b; } else { month = a; day = b; }
    }
    const iso = validISO(y, month, day);
    return iso ? { iso, ambiguous } : null;
  }
  const monthOf = (t) => MONTHS.indexOf(t.slice(0, 3).toLowerCase()) + 1;
  m = s.match(/^(\d{1,2})[\s-]+([a-z]{3,})[\s,-]+(\d{4})/i);
  if (m && monthOf(m[2])) { const iso = validISO(+m[3], monthOf(m[2]), +m[1]); return iso ? { iso, ambiguous: false } : null; }
  m = s.match(/^([a-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})/i);
  if (m && monthOf(m[1])) { const iso = validISO(+m[3], monthOf(m[1]), +m[2]); return iso ? { iso, ambiguous: false } : null; }
  return null;
}

export function parseType(v) {
  const n = norm(v);
  if (!n || ['expense', 'expenses', 'exp', 'e', 'debit', 'dr', 'out', 'spending', 'withdrawal', 'payment'].includes(n)) return 'expense';
  if (['income', 'in', 'i', 'credit', 'cr', 'deposit', 'earning', 'earnings'].includes(n)) return 'income';
  return null;
}

/**
 * Works out what importing `rows` would do, without changing anything.
 * options: { createMissing = true, skipDuplicates = true, dayFirst = false }
 */
export function planImport(rows, state, options = {}) {
  const opts = { createMissing: true, skipDuplicates: true, dayFirst: false, ...options };
  const head = findHeader(rows);
  if (!head) {
    return { error: 'Could not find a header row with "Date" and "Amount" columns. Download the sample Excel to see the expected layout.' };
  }
  const get = (row, key) => (head.map[key] == null ? '' : row[head.map[key]] ?? '');
  const text = (v) => String(v ?? '').trim();

  const catKey = (type, name) => `${type}|${norm(name)}`;
  const cats = new Map(state.categories.map((c) => [catKey(c.type, c.name), c.id]));
  const lists = Object.fromEntries([...LIST_FIELDS.map((f) => f.list), 'accounts']
    .map((l) => [l, new Map((state[l] ?? []).map((x) => [norm(x.name), x.id]))]));
  const newItems = { categories: new Map(), accounts: new Map(), ...Object.fromEntries(LIST_FIELDS.map((f) => [f.list, new Map()])) };

  const catName = new Map(state.categories.map((c) => [c.id, c.name]));
  const dupKey = (date, type, amount, cat, note) => [date, type, amount.toFixed(2), norm(cat), norm(note)].join('|');
  const existing = new Set(state.transactions.map((t) => dupKey(t.date, t.type, Number(t.amount) || 0, catName.get(t.categoryId) ?? '', t.note ?? '')));

  const ref = (map, key, name, coll, extra = {}) => {
    if (!name) return null;
    if (map.has(key)) return { id: map.get(key) };
    if (!newItems[coll].has(key)) newItems[coll].set(key, { name, ...extra });
    return opts.createMissing ? { name, ...extra } : null;
  };

  const out = [];
  const errors = [];
  let duplicates = 0;
  let ambiguousDates = 0;
  for (let i = head.index + 1; i < rows.length; i++) {
    const row = rows[i] ?? [];
    if (!row.some((c) => text(c) !== '')) continue;
    const rowNo = i + 1;
    const d = parseDate(get(row, 'date'), opts.dayFirst);
    const type = parseType(get(row, 'type'));
    const amountRaw = parseAmount(get(row, 'amount'));
    if (!d) { errors.push(`Row ${rowNo}: date "${text(get(row, 'date'))}" not recognised`); continue; }
    if (!type) { errors.push(`Row ${rowNo}: type "${text(get(row, 'type'))}" should be Expense or Income`); continue; }
    if (!Number.isFinite(amountRaw) || amountRaw === 0) { errors.push(`Row ${rowNo}: amount "${text(get(row, 'amount'))}" is missing or not a number`); continue; }
    if (d.ambiguous) ambiguousDates++;
    const amount = Math.round(Math.abs(amountRaw) * 100) / 100;
    const category = text(get(row, 'category'));
    const note = text(get(row, 'note'));
    const comments = text(get(row, 'comments'));
    const refs = {
      categoryId: ref(cats, catKey(type, category), category, 'categories', { type }),
      accountId: ref(lists.accounts, norm(text(get(row, 'account'))), text(get(row, 'account')), 'accounts'),
    };
    for (const f of LIST_FIELDS) {
      const name = type === 'expense' ? text(get(row, f.col)) : '';
      refs[f.field] = ref(lists[f.list], norm(name), name, f.list);
    }
    const key = dupKey(d.iso, type, amount, category, note);
    if (existing.has(key)) {
      duplicates++;
      if (opts.skipDuplicates) continue;
    }
    out.push({ row: rowNo, date: d.iso, type, amount, note, comments, refs });
  }

  const totals = { expense: 0, income: 0, expenseCount: 0, incomeCount: 0 };
  for (const r of out) { totals[r.type] += r.amount; totals[`${r.type}Count`]++; }
  totals.expense = Math.round(totals.expense * 100) / 100;
  totals.income = Math.round(totals.income * 100) / 100;
  const dates = out.map((r) => r.date).sort();
  return {
    options: opts,
    rows: out,
    errors,
    duplicates,
    ambiguousDates,
    totals,
    dateRange: dates.length ? [dates[0], dates[dates.length - 1]] : null,
    newItems: Object.fromEntries(Object.entries(newItems).map(([k, m]) => [k, [...m.values()]])),
  };
}

/** Adds the planned transactions (and any new list values) to `state`. Returns how many were added. */
export function applyImport(state, plan, uid) {
  const created = new Map();
  const resolve = (coll, r) => {
    if (!r) return null;
    if (r.id) return r.id;
    const key = `${coll}|${r.type ?? ''}|${norm(r.name)}`;
    if (created.has(key)) return created.get(key);
    const id = uid();
    if (coll === 'categories') state.categories.push({ id, type: r.type, name: r.name, icon: '🏷️', budget: 0 });
    else if (coll === 'accounts') state.accounts.push({ id, name: r.name });
    else state[coll].push({ id, name: r.name, icon: LIST_FIELDS.find((f) => f.list === coll)?.icon ?? '🏷️' });
    created.set(key, id);
    return id;
  };
  const now = Date.now();
  plan.rows.forEach((r, i) => {
    const t = {
      id: uid(),
      createdAt: now + i,
      type: r.type,
      amount: r.amount,
      categoryId: resolve('categories', r.refs.categoryId),
      accountId: resolve('accounts', r.refs.accountId),
      date: r.date,
      note: r.note,
      comments: r.comments ?? '',
    };
    for (const f of LIST_FIELDS) t[f.field] = r.type === 'expense' ? resolve(f.list, r.refs[f.field]) : null;
    state.transactions.push(t);
  });
  return plan.rows.length;
}

// ---------- Workbooks ----------

const WIDTHS = [12, 10, 12, 22, 18, 18, 16, 16, 34, 44];

/** Sheets for buildXlsx: Transactions (with dropdowns), Lists and, for the sample, Instructions. */
export function workbookSheets(state, txns, { sample = false, today = new Date() } = {}) {
  const expense = state.categories.filter((c) => c.type === 'expense');
  const income = state.categories.filter((c) => c.type === 'income');
  const allCats = [...expense, ...income];
  const names = (list) => (list ?? []).map((x) => x.name);
  const listCols = [
    ['Category', allCats.map((c) => c.name)],
    ['Category Type', allCats.map((c) => (c.type === 'income' ? 'Income' : 'Expense'))],
    ['Main Category', names(state.mainCategories)],
    ['Shop', names(state.shops)],
    ['Pay Method', names(state.payMethods)],
    ['Account', names(state.accounts)],
  ];
  const listRows = [listCols.map(([h]) => ({ header: h }))];
  const longest = Math.max(0, ...listCols.map(([, v]) => v.length));
  for (let i = 0; i < longest; i++) listRows.push(listCols.map(([, v]) => v[i] ?? null));

  const byId = (list, id) => (list ?? []).find((x) => x.id === id)?.name ?? '';
  const rowFor = (t) => [
    { date: t.date }, t.type === 'income' ? 'Income' : 'Expense', { amount: Number(t.amount) || 0 },
    byId(state.categories, t.categoryId), byId(state.mainCategories, t.mainCategoryId), byId(state.shops, t.shopId),
    byId(state.payMethods, t.payMethodId), byId(state.accounts, t.accountId), t.note ?? '', t.comments ?? '',
  ];

  let dataRows;
  if (sample) {
    const day = (offset) => {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    };
    const pick = (list, name) => (list ?? []).find((x) => norm(x.name) === norm(name))?.name ?? list?.[0]?.name ?? '';
    const acc = state.accounts?.[0]?.name ?? '';
    dataRows = [
      [{ date: day(-2) }, 'Expense', { amount: 42.5 }, pick(expense, 'Groceries'), pick(state.mainCategories, 'Food'),
        pick(state.shops, 'Supermarket'), pick(state.payMethods, 'Debit Card'), acc, 'Weekly shop', 'Bought extra for the weekend party'],
      [{ date: day(-1) }, 'Income', { amount: 3600 }, pick(income, 'Salary'), '', '', '', acc, 'Monthly salary'],
      [{ date: day(0) }, 'Expense', { amount: 38.2 }, pick(expense, 'Fuel'), pick(state.mainCategories, 'Transport'),
        pick(state.shops, 'Petrol Station'), pick(state.payMethods, 'Credit Card'), acc, ''],
    ];
  } else {
    dataRows = txns.map(rowFor);
  }

  const last = Math.max(1000, dataRows.length + 500);
  const listRange = (i) => (listCols[i][1].length ? `Lists!$${String.fromCharCode(65 + i)}$2:$${String.fromCharCode(65 + i)}$${listCols[i][1].length + 1}` : null);
  const newValue = 'This value is not in the list. Click Yes to keep it: it will be added to the app when you import.';
  const validations = [
    { sqref: `B2:B${last}`, values: ['Expense', 'Income'], error: 'Type should be Expense or Income.' },
    { sqref: `D2:D${last}`, range: listRange(0), error: newValue },
    { sqref: `E2:E${last}`, range: listRange(2), error: newValue },
    { sqref: `F2:F${last}`, range: listRange(3), error: newValue },
    { sqref: `G2:G${last}`, range: listRange(4), error: newValue },
    { sqref: `H2:H${last}`, range: listRange(5), error: newValue },
  ].filter((v) => v.values || v.range);

  const sheets = [
    { name: 'Transactions', freeze: true, widths: WIDTHS, rows: [COLUMNS.map((h) => ({ header: h })), ...dataRows], validations },
    { name: 'Lists', freeze: true, widths: [22, 14, 18, 18, 16, 16], rows: listRows },
  ];
  if (sample) {
    const lines = [
      'Add one row per transaction on the Transactions sheet. Keep the header row; you can delete the example rows.',
      'Date: a date, e.g. 2026-12-31 (cells formatted as dates work best).',
      'Type: Expense or Income. Leave blank for Expense.',
      'Amount: a positive number, without the currency symbol.',
      'Category, Main Category, Shop, Pay Method and Account: choose from the dropdown, or type a new name. New names are added to the app when you import (you can turn this off in the preview).',
      'Main Category, Shop and Pay Method are only used for expenses.',
      'Note: optional, a short description shown in the list.',
      'Comments: optional, any longer details.',
      'Then open the app: Transactions → Import/Export → Import from Excel or CSV, and choose this file. You will see a preview before anything is added.',
      'Rows that match a transaction already in the app (same date, type, amount, category and note) are skipped, so importing the same file twice is safe.',
    ];
    sheets.push({ name: 'Instructions', widths: [110], rows: [[{ header: 'How to fill in this file' }], ...lines.map((l) => [{ text: l }])] });
  }
  return sheets;
}
