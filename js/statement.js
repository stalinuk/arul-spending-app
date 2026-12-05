// Reading bank and card statements (CSV/Excel rows or OFX/QFX) into "uploaded" transactions that wait
// for review, plus the suggestions used when one is moved into the real transactions. Pure functions.

import { parseAmount, parseDate } from './importer.js';
import { findRule, sortTransactions } from './logic.js';

const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const letters = (s) => String(s ?? '').toLowerCase().replace(/[^a-z]/g, '');
const round2 = (n) => Math.round(n * 100) / 100;

// Header names banks use, most preferred first (e.g. transaction date before posting date).
const HEADERS = {
  date: ['transaction date', 'trans. date', 'trans date', 'date', 'posting date', 'post date', 'posted date', 'value date', 'booking date'],
  description: ['description', 'transaction description', 'payee', 'merchant', 'merchant name', 'name', 'details',
    'transaction details', 'narrative', 'memo', 'reference'],
  amount: ['amount', 'transaction amount', 'amount (usd)', 'amount ($)', 'amount usd'],
  debit: ['debit', 'debits', 'withdrawal', 'withdrawals', 'debit amount', 'money out', 'paid out', 'charges', 'charge'],
  credit: ['credit', 'credits', 'deposit', 'deposits', 'credit amount', 'money in', 'paid in'],
  type: ['type', 'transaction type', 'debit/credit', 'dr/cr', 'credit/debit'],
  category: ['category', 'merchant category', 'transaction category'],
};

// Stores recognised even before the user has added them as shops.
const KNOWN_MERCHANTS = [
  { match: ['walmart', 'walmrt', 'wmsupercenter', 'wmsc'], name: 'Walmart' },
  { match: ['costco'], name: 'Costco' },
];

export function findStatementHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const cells = (rows[i] ?? []).map(norm);
    const map = {};
    for (const [key, names] of Object.entries(HEADERS)) {
      let best = Infinity;
      cells.forEach((c, col) => {
        const rank = names.indexOf(c);
        if (rank >= 0 && rank < best) { best = rank; map[key] = col; }
      });
    }
    if (map.date != null && (map.amount != null || map.debit != null || map.credit != null)) {
      if (map.description == null && map.category != null) map.description = map.category;
      return { index: i, map };
    }
  }
  return null;
}

const TYPE_WORDS = {
  expense: ['debit', 'dr', 'sale', 'purchase', 'withdrawal', 'fee', 'charge', 'payment sent', 'pos'],
  income: ['credit', 'cr', 'deposit', 'refund', 'return', 'payment', 'interest', 'payment received'],
};

/**
 * Turns spreadsheet rows into statement items.
 * options.negativeIs: 'expense' | 'income' | undefined (auto-detect) — only matters for a single signed Amount column.
 */
export function statementFromRows(rows, { dayFirst = false, negativeIs } = {}) {
  const head = findStatementHeader(rows);
  if (!head) {
    return { error: 'Could not find the transactions in this file. It needs a header row with a Date column and an Amount (or Debit/Credit) column.' };
  }
  const get = (row, k) => (head.map[k] == null ? '' : row[head.map[k]] ?? '');
  const single = head.map.amount != null;
  const raw = [];
  let skipped = 0;
  let ambiguousDates = 0;
  for (let i = head.index + 1; i < rows.length; i++) {
    const row = rows[i] ?? [];
    if (!row.some((c) => String(c ?? '').trim() !== '')) continue;
    const d = parseDate(get(row, 'date'), dayFirst);
    let amount;
    let fixedType = null;
    if (single) {
      amount = parseAmount(get(row, 'amount'));
    } else {
      const debit = parseAmount(get(row, 'debit'));
      const credit = parseAmount(get(row, 'credit'));
      if (Number.isFinite(debit) && debit !== 0) { amount = Math.abs(debit); fixedType = 'expense'; } else if (Number.isFinite(credit) && credit !== 0) { amount = Math.abs(credit); fixedType = 'income'; } else if (Number.isFinite(debit) || Number.isFinite(credit)) { amount = 0; fixedType = Number.isFinite(debit) ? 'expense' : 'income'; }
    }
    if (!d || !Number.isFinite(amount)) { skipped++; continue; }
    if (d.ambiguous) ambiguousDates++;
    raw.push({
      row: i + 1, date: d.iso, amount, fixedType,
      typeWord: norm(get(row, 'type')),
      description: String(get(row, 'description') ?? '').replace(/\s+/g, ' ').trim(),
      bankCategory: head.map.category != null && head.map.category !== head.map.description ? String(get(row, 'category')).trim() : '',
    });
  }

  // Which way round are the signs? Bank accounts show spending as negative; some card exports show it as positive.
  const neg = raw.filter((r) => r.amount < 0).length;
  const pos = raw.filter((r) => r.amount > 0).length;
  const detected = neg >= pos ? 'expense' : 'income';
  const signIs = negativeIs ?? detected;
  const typeFromWord = (w) => {
    if (!w) return null;
    if (TYPE_WORDS.income.includes(w)) return 'income';
    if (TYPE_WORDS.expense.includes(w)) return 'expense';
    return null;
  };

  const items = raw.map((r) => {
    let type = r.fixedType;
    if (!type) {
      if (neg === 0 && typeFromWord(r.typeWord)) type = typeFromWord(r.typeWord); // unsigned amounts with a Debit/Credit column
      else if (r.amount < 0) type = signIs;
      else if (r.amount === 0) type = typeFromWord(r.typeWord) ?? 'expense'; // $0.00: no sign to go by
      else type = signIs === 'expense' ? 'income' : 'expense';
    }
    return { row: r.row, date: r.date, amount: round2(Math.abs(r.amount)), type, description: r.description, bankCategory: r.bankCategory };
  });
  // `signed`: one Amount column with negative numbers, so the user may need to flip which sign means spending.
  return { items, skipped, ambiguousDates, signed: single && neg > 0, detectedNegative: detected, negativeIs: signIs };
}

/** OFX / QFX (Quicken / Money) statements. In OFX, negative amounts are always money out. */
export function parseOFX(text) {
  const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  const items = [];
  let skipped = 0;
  const blocks = String(text).split(/<STMTTRN>/i).slice(1);
  blocks.forEach((block, i) => {
    const body = block.split(/<\/STMTTRN>/i)[0];
    const tag = (name) => decode((body.match(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i'))?.[1] ?? '').trim());
    const dm = tag('DTPOSTED').match(/^(\d{4})(\d{2})(\d{2})/) || tag('DTUSER').match(/^(\d{4})(\d{2})(\d{2})/);
    const amount = parseFloat(tag('TRNAMT').replace(',', '.'));
    if (!dm || !Number.isFinite(amount)) { skipped++; return; }
    const name = tag('NAME');
    const memo = tag('MEMO');
    items.push({
      row: i + 1,
      date: `${dm[1]}-${dm[2]}-${dm[3]}`,
      amount: round2(Math.abs(amount)),
      type: amount <= 0 ? 'expense' : 'income',
      description: (name && memo && !memo.toLowerCase().includes(name.toLowerCase()) ? `${name} ${memo}` : name || memo).replace(/\s+/g, ' ').trim(),
      bankCategory: '',
    });
  });
  if (!items.length && !skipped) return { error: 'No transactions were found in this OFX/QFX file.' };
  return { items, skipped, ambiguousDates: 0, signed: false };
}

export const isOFX = (text) => /<OFX>|OFXHEADER/i.test(String(text).slice(0, 4000));

const uploadKey = (u) => [u.date, u.type, Number(u.amount).toFixed(2), norm(u.description)].join('|');

/**
 * Splits statement items into new ones and ones already uploaded (pending, moved or deleted).
 * Counts are compared, so two identical purchases on one day are both kept, but uploading
 * the same statement again adds nothing.
 */
export function splitNewUploads(items, uploads) {
  const seen = new Map();
  for (const u of uploads ?? []) seen.set(uploadKey(u), (seen.get(uploadKey(u)) || 0) + 1);
  const fresh = [];
  let duplicates = 0;
  for (const it of items) {
    const k = uploadKey(it);
    if (seen.get(k) > 0) { seen.set(k, seen.get(k) - 1); duplicates++; } else fresh.push(it);
  }
  return { fresh, duplicates };
}

const NOISE = new Set(['pos', 'debit', 'credit', 'purchase', 'card', 'visa', 'mastercard', 'ach', 'web', 'recurring', 'payment', 'sq',
  'tst', 'pp', 'www', 'com', 'inc', 'llc', 'ltd', 'co', 'the', 'checkcard', 'chkcard', 'dbt', 'crd', 'pmt', 'online', 'transfer', 'xx', 'xxxx']);

/** A short, stable key for the merchant in a statement description, e.g. "WAL-MART #1234 TX" -> "wal mart". */
export function merchantKey(description) {
  const words = String(description ?? '').toLowerCase().replace(/[^a-z]+/g, ' ').trim().split(' ')
    .filter((w) => w.length > 1 && !NOISE.has(w));
  return words.slice(0, 2).join(' ');
}

export function knownMerchant(description) {
  const s = letters(description);
  return KNOWN_MERCHANTS.find((m) => m.match.some((x) => s.includes(x)))?.name ?? null;
}

/** Possible duplicates already in the transactions: same type and amount within 3 days. */
export function possibleDuplicate(upload, transactions) {
  const t0 = Date.parse(upload.date);
  return transactions.find((t) => t.type === upload.type && Math.abs(Number(t.amount) - upload.amount) < 0.005
    && Math.abs(Date.parse(t.date) - t0) <= 3 * 864e5) ?? null;
}

/**
 * Pre-fills the transaction form for an uploaded item. Uses the last transaction moved from the same
 * merchant first, then shop names found in the description, then the bank's category name.
 * shopId may be "new:<Name>" for a recognised store (Walmart, Costco) that is not a shop yet.
 */
/**
 * The pay method named in a statement's file name, e.g. "Chase_Credit_Card_Dec.pdf" gives "Credit Card".
 * Whole words only, so "checking.csv" is not "Check"; a name of several words also matches run together
 * ("ChaseCreditCard.pdf"). The longest matching name wins. Returns its id, or '' when none matches.
 */
export function payMethodFromFileName(fileName, payMethods = []) {
  const words = (x) => String(x ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const base = String(fileName ?? '').replace(/\.[a-z0-9]+$/i, '');
  const file = ` ${words(base).join(' ')} `;
  const compact = file.replace(/ /g, '');
  const best = payMethods
    .map((p) => ({ p, w: words(p.name) }))
    .filter(({ w }) => w.length && (file.includes(` ${w.join(' ')} `) || (w.length > 1 && compact.includes(w.join('')))))
    .sort((a, b) => b.w.join('').length - a.w.join('').length)[0];
  return best?.p.id ?? '';
}

export function suggestDraft(upload, state) {
  const key = merchantKey(upload.description);
  const prev = key ? sortTransactions(state.transactions.filter((t) => t.importedFrom && t.type === upload.type
    && merchantKey(t.importedFrom) === key))[0] : null;
  const desc = letters(upload.description);
  const shop = [...(state.shops ?? [])].filter((s) => letters(s.name).length >= 3 && desc.includes(letters(s.name)))
    .sort((a, b) => letters(b.name).length - letters(a.name).length)[0];
  const known = knownMerchant(upload.description);
  const knownShop = known && (state.shops ?? []).find((s) => letters(s.name) === letters(known));
  const cat = upload.bankCategory && state.categories.find((c) => norm(c.name) === norm(upload.bankCategory));
  const categoryId = prev?.categoryId ?? cat?.id ?? '';
  const catDefault = categoryId && state.categories.find((c) => c.id === categoryId)?.mainCategoryId;
  const defaultMain = catDefault && (state.mainCategories ?? []).some((m) => m.id === catDefault) ? catDefault : undefined;
  const lastMain = categoryId && sortTransactions(state.transactions.filter((t) => t.categoryId === categoryId && t.mainCategoryId))[0];
  const draft = {
    type: upload.type,
    amount: upload.amount,
    date: upload.date,
    note: (prev?.note || upload.description).slice(0, 80),
    categoryId,
    mainCategoryId: prev?.mainCategoryId ?? defaultMain ?? lastMain?.mainCategoryId ?? '',
    shopId: prev?.shopId ?? shop?.id ?? knownShop?.id ?? (known ? `new:${known}` : ''),
    payMethodId: upload.payMethodId ?? prev?.payMethodId ?? '',
    importedFrom: upload.description,
  };
  // A Note rule (Settings) for text in the description fills in what it sets.
  const rule = findRule(state.rules, upload.description);
  if (rule) {
    const has = (list, id) => Boolean(id) && (state[list] ?? []).some((x) => x.id === id);
    if (has('categories', rule.categoryId)) draft.categoryId = rule.categoryId;
    const catMain = state.categories.find((c) => c.id === rule.categoryId)?.mainCategoryId;
    const main = has('mainCategories', rule.mainCategoryId) ? rule.mainCategoryId : (has('mainCategories', catMain) ? catMain : null);
    if (main) draft.mainCategoryId = main;
    if (has('shops', rule.shopId)) draft.shopId = rule.shopId;
    // The pay method chosen for the whole statement (e.g. from its file name) wins over a rule's.
    if (has('payMethods', rule.payMethodId) && !upload.payMethodId) draft.payMethodId = rule.payMethodId;
  }
  return draft;
}
