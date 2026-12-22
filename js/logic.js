// Pure, DOM-free helpers. Everything here is covered by tests/logic.test.js.

export const PERIODS = ['weekly', 'monthly', 'quarterly', 'yearly', 'all'];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const pad = (n) => String(n).padStart(2, '0');
export const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export function toISO(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function parseISO(s) {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** The same day n months later (or earlier), kept within the month: 31 Jan + 1 month = 28/29 Feb. */
export function addMonths(iso, n) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const first = new Date(y, m - 1 + n, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return toISO(new Date(first.getFullYear(), first.getMonth(), Math.min(d, last)));
}

/**
 * Categories are one list for expenses and income. Older data had separate lists, so a name could
 * appear twice: keep the first, point transactions at it, and keep a budget if only the other had one.
 * Mutates state; returns true when anything changed.
 */
export function mergeSameNameCategories(state) {
  const keep = new Map();
  const remap = new Map();
  for (const c of state.categories ?? []) {
    const key = String(c.name ?? '').trim().toLowerCase();
    const first = keep.get(key);
    if (!first) { keep.set(key, c); continue; }
    remap.set(c.id, first.id);
    if (!first.budget && c.budget) first.budget = c.budget;
  }
  if (!remap.size) return false;
  state.categories = state.categories.filter((c) => !remap.has(c.id));
  for (const t of state.transactions ?? []) if (remap.has(t.categoryId)) t.categoryId = remap.get(t.categoryId);
  return true;
}

const fold = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

/** A rule's texts: "Moto, QT,  exxon" -> ['Moto', 'QT', 'exxon'], tidied, without repeats (ignoring capitals). */
export function ruleTexts(text) {
  const seen = new Set();
  const out = [];
  for (const part of String(text ?? '').split(',')) {
    const t = part.replace(/\s+/g, ' ').trim();
    if (t && !seen.has(fold(t))) { seen.add(fold(t)); out.push(t); }
  }
  return out;
}

/**
 * Note rules: { text, categoryId, mainCategoryId, shopId, payMethodId }, where text may hold several texts
 * separated by commas. Returns { rule, text } for the text that appears in `note`, ignoring capitals and extra
 * spaces, or null. The longest matching text wins, so "costco gas" beats "costco".
 */
export function matchRule(rules, note) {
  const hay = fold(note);
  if (!hay) return null;
  let best = null;
  let bestLen = 0;
  for (const rule of rules ?? []) {
    for (const text of ruleTexts(rule.text)) {
      const t = fold(text);
      if (t.length > bestLen && hay.includes(t)) { best = { rule, text }; bestLen = t.length; }
    }
  }
  return best;
}

export const findRule = (rules, note) => matchRule(rules, note)?.rule ?? null;

/**
 * Takes `texts` out of every rule except the one with id `keepId`, to combine them into that rule.
 * Rules left with no text are dropped. Returns { rules, removed, trimmed } (removed/trimmed: the rules before the change).
 */
export function absorbRules(rules, keepId, texts) {
  const take = new Set(texts.map(fold));
  const out = [];
  const removed = [];
  const trimmed = [];
  for (const r of rules ?? []) {
    const all = ruleTexts(r.text);
    const left = all.filter((t) => !take.has(fold(t)));
    if (r.id === keepId || left.length === all.length) out.push(r);
    else if (!left.length) removed.push(r);
    else { trimmed.push(r); out.push({ ...r, text: left.join(', ') }); }
  }
  return { rules: out, removed, trimmed };
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/**
 * The date range for a period type, shifted by `offset` periods from the one containing `ref`.
 * Dates are ISO strings (YYYY-MM-DD); "all" has open ends (null).
 */
export function periodRange(type, offset = 0, ref = new Date()) {
  const y = ref.getFullYear();
  const m = ref.getMonth();
  let s;
  let e;
  let label;
  switch (type) {
    case 'weekly': {
      const sinceMonday = (ref.getDay() + 6) % 7;
      s = new Date(y, m, ref.getDate() - sinceMonday + offset * 7);
      e = new Date(s.getFullYear(), s.getMonth(), s.getDate() + 6);
      label = `${s.getDate()} ${MONTHS[s.getMonth()]} – ${e.getDate()} ${MONTHS[e.getMonth()]} ${e.getFullYear()}`;
      break;
    }
    case 'monthly':
      s = new Date(y, m + offset, 1);
      e = new Date(s.getFullYear(), s.getMonth() + 1, 0);
      label = `${MONTHS_FULL[s.getMonth()]} ${s.getFullYear()}`;
      break;
    case 'quarterly':
      s = new Date(y, (Math.floor(m / 3) + offset) * 3, 1);
      e = new Date(s.getFullYear(), s.getMonth() + 3, 0);
      label = `Q${Math.floor(s.getMonth() / 3) + 1} ${s.getFullYear()}`;
      break;
    case 'yearly':
      s = new Date(y + offset, 0, 1);
      e = new Date(y + offset, 11, 31);
      label = String(y + offset);
      break;
    default:
      return { start: null, end: null, label: 'All Time' };
  }
  return { start: toISO(s), end: toISO(e), label };
}

// ---------- Comparing two months or two years ----------

/** A month ('2026-11') or year ('2026') as a date range with a short label. */
export function compareRange(unit, key) {
  if (unit === 'year') return { start: `${key}-01-01`, end: `${key}-12-31`, label: String(key) };
  const [y, m] = String(key).split('-').map(Number);
  return { start: `${key}-01`, end: `${key}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`, label: `${MONTHS[m - 1]} ${y}` };
}

/** The month ('2026-12') or year ('2026') that `today` falls in. */
export const compareKey = (unit, today = new Date()) => (unit === 'year' ? toISO(today).slice(0, 4) : toISO(today).slice(0, 7));

/**
 * The months or years to choose from, newest first. Months: every month that has a transaction (future ones
 * too, unless `hideFuture`) plus this month and the one before, so one odd date (a mistyped year) cannot
 * push the months in use out of the list. Years: every year from the latest to the earliest transaction.
 * Dates that are not 'YYYY-MM-DD' are left out.
 */
export function comparePeriods(unit, txns, today = new Date(), { hideFuture = false } = {}) {
  const now = toISO(today);
  const dates = (txns ?? []).map((t) => t.date)
    .filter((d) => typeof d === 'string' && /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(d) && (!hideFuture || d <= now)).sort();
  const size = unit === 'year' ? 4 : 7;
  const prev = unit === 'year' ? String(Number(now.slice(0, 4)) - 1)
    : toISO(new Date(today.getFullYear(), today.getMonth() - 1, 1)).slice(0, 7);
  if (unit !== 'year') return [...new Set([now.slice(0, 7), prev, ...dates.map((d) => d.slice(0, 7))])].sort().reverse();
  const newest = [now.slice(0, size), dates.at(-1)?.slice(0, size) ?? ''].sort().at(-1);
  const oldest = [prev, dates[0]?.slice(0, size) ?? prev].sort()[0];
  const out = [];
  let y = Number(newest.slice(0, 4));
  let m = unit === 'year' ? 1 : Number(newest.slice(5, 7));
  while (out.length < 600) {
    const key = unit === 'year' ? String(y) : `${y}-${String(m).padStart(2, '0')}`;
    out.push(key);
    if (key <= oldest) break;
    if (unit === 'year') y--;
    else if (--m === 0) { m = 12; y--; }
  }
  return out;
}

/**
 * Totals of two sets of transactions side by side, grouped by `field` (e.g. categoryId, mainCategoryId).
 * Rows: { id, name, icon, a, b, diff, pct } (pct is null when there was nothing in A), biggest first.
 */
export function compareTotals(txnsA, txnsB, field, items, emptyName = 'Not set') {
  const a = new Map(groupTotals(txnsA, field, items, emptyName).map((r) => [r.id, r]));
  const b = new Map(groupTotals(txnsB, field, items, emptyName).map((r) => [r.id, r]));
  // The change compares sizes, so expenses saved as negative numbers (-300 → -500) still read as $200 more.
  const pct = (x, y) => (x ? round2(((Math.abs(y) - Math.abs(x)) / Math.abs(x)) * 100) : null);
  const diff = (x, y) => round2(Math.abs(y) - Math.abs(x));
  const rows = [...new Set([...a.keys(), ...b.keys()])].map((id) => {
    const ra = a.get(id); const rb = b.get(id);
    const va = ra?.amount ?? 0; const vb = rb?.amount ?? 0;
    return { id, name: (ra ?? rb).name, icon: (ra ?? rb).icon, a: va, b: vb, diff: diff(va, vb), pct: pct(va, vb) };
  }).sort((x, y) => Math.max(Math.abs(y.a), Math.abs(y.b)) - Math.max(Math.abs(x.a), Math.abs(x.b)) || x.name.localeCompare(y.name));
  const ta = round2(rows.reduce((n, r) => n + r.a, 0));
  const tb = round2(rows.reduce((n, r) => n + r.b, 0));
  return { rows, total: { a: ta, b: tb, diff: diff(ta, tb), pct: pct(ta, tb) } };
}

/**
 * The transactions "Delete transactions" would remove: all of them, or only those dated after `after`
 * ('YYYY-MM-DD'; that day itself is kept). Transactions marked keep (Delete with "Delete transactions": No) always stay.
 */
export function bulkDeleteTargets(txns, { after = '' } = {}) {
  return (txns ?? []).filter((t) => !t.keep && (!after || t.date > after));
}

export function inRange(date, range) {
  return (!range.start || date >= range.start) && (!range.end || date <= range.end);
}

export function visibleTransactions(txns, range, { hideFuture = false, today = toISO(new Date()) } = {}) {
  return txns.filter((t) => inRange(t.date, range)
    && (!hideFuture || t.date <= today));
}

/** Totals plus per-category breakdowns, largest first. */
export function summarize(txns, categories) {
  const byId = new Map(categories.map((c) => [c.id, c]));
  let income = 0;
  let expense = 0;
  const exp = new Map();
  const inc = new Map();
  for (const t of txns) {
    const amt = Number(t.amount) || 0;
    const map = t.type === 'income' ? inc : exp;
    if (t.type === 'income') income += amt; else expense += amt;
    map.set(t.categoryId ?? null, (map.get(t.categoryId ?? null) || 0) + amt);
  }
  const list = (map) => [...map].map(([id, amount]) => ({
    id,
    name: byId.get(id)?.name ?? 'Uncategorized',
    icon: byId.get(id)?.icon ?? '🏷️',
    amount: round2(amount),
  })).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount) || a.name.localeCompare(b.name));
  return {
    income: round2(income),
    expense: round2(expense),
    // Sizes, so expenses saved as negative numbers (as some bank files do) still take away from income.
    balance: round2(Math.abs(income) - Math.abs(expense)),
    expenseByCategory: list(exp),
    incomeByCategory: list(inc),
  };
}

/** Totals per item of a list field (e.g. shopId), largest first; unknown or empty ids go under `emptyName`. */
export function groupTotals(txns, field, items, emptyName = 'Not set') {
  const byId = new Map(items.map((i) => [i.id, i]));
  const map = new Map();
  for (const t of txns) {
    const id = byId.has(t[field]) ? t[field] : null;
    map.set(id, (map.get(id) || 0) + (Number(t.amount) || 0));
  }
  return [...map].map(([id, amount]) => ({
    id,
    name: id ? byId.get(id).name : emptyName,
    icon: id ? byId.get(id).icon : '❔',
    amount: round2(amount),
  })).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount) || a.name.localeCompare(b.name));
}

/** Net balance of everything before the range starts (for "Carry Over"). */
export function carryOverBalance(txns, range, { hideFuture = false, today = toISO(new Date()) } = {}) {
  if (!range.start) return 0;
  let total = 0;
  for (const t of txns) {
    if (t.date >= range.start || (hideFuture && t.date > today)) continue;
    total += t.type === 'income' ? Number(t.amount) || 0 : -(Number(t.amount) || 0);
  }
  return round2(total);
}

/** Budgets are stored per month; this scales them to the selected period. */
export function budgetFactor(type) {
  return { weekly: 12 / 52, monthly: 1, quarterly: 3, yearly: 12 }[type] ?? null;
}

export function formatMoney(n, symbol = '$', { sign = false } = {}) {
  const v = round2(n);
  const abs = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const prefix = v < 0 ? '-' : (sign && v > 0 ? '+' : '');
  return `${prefix}${symbol}${abs}`;
}

export function formatDateLong(iso) {
  const d = parseISO(iso);
  return `${WEEKDAYS[d.getDay()]}, ${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

export function sortTransactions(txns, mode = 'date-desc') {
  const byDate = (a, b) => a.date.localeCompare(b.date) || (a.createdAt ?? 0) - (b.createdAt ?? 0);
  const cmp = {
    'date-desc': (a, b) => byDate(b, a),
    'date-asc': byDate,
    'amount-desc': (a, b) => b.amount - a.amount || byDate(b, a),
    'amount-asc': (a, b) => a.amount - b.amount || byDate(b, a),
  }[mode] ?? ((a, b) => byDate(b, a));
  return [...txns].sort(cmp);
}

/** Income/expense per sub-period: days for a week or month, months for a quarter or year, years for all time. */
export function cashFlow(txns, range, type) {
  const buckets = [];
  let keyOf;
  if (type === 'all') {
    if (!txns.length) return [];
    const years = txns.map((t) => Number(t.date.slice(0, 4)));
    for (let y = Math.min(...years); y <= Math.max(...years); y++) buckets.push({ key: String(y), label: String(y) });
    keyOf = (t) => t.date.slice(0, 4);
  } else if (type === 'yearly' || type === 'quarterly') {
    const s = parseISO(range.start);
    const e = parseISO(range.end);
    for (let d = new Date(s); d <= e; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
      buckets.push({ key: `${d.getFullYear()}-${pad(d.getMonth() + 1)}`, label: MONTHS[d.getMonth()] });
    }
    keyOf = (t) => t.date.slice(0, 7);
  } else {
    const s = parseISO(range.start);
    const e = parseISO(range.end);
    for (let d = new Date(s); d <= e; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
      buckets.push({ key: toISO(d), label: type === 'weekly' ? WEEKDAYS[d.getDay()] : String(d.getDate()) });
    }
    keyOf = (t) => t.date;
  }
  const map = new Map(buckets.map((b) => [b.key, { ...b, income: 0, expense: 0 }]));
  for (const t of txns) {
    const b = map.get(keyOf(t));
    if (b) b[t.type === 'income' ? 'income' : 'expense'] += Number(t.amount) || 0;
  }
  return [...map.values()].map((b) => ({ ...b, income: round2(b.income), expense: round2(b.expense) }));
}

function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheets treating text as a formula
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCSV(txns, categories, { mainCategories = [], shops = [], payMethods = [] } = {}) {
  const names = (list) => new Map(list.map((x) => [x.id, x.name]));
  const cat = names(categories);
  const main = names(mainCategories);
  const shop = names(shops);
  const pay = names(payMethods);
  const rows = [['Date', 'Type', 'Main Category', 'Category', 'Shop', 'Pay Method', 'Amount', 'Note', 'Comments']];
  for (const t of txns) {
    rows.push([t.date, t.type === 'income' ? 'Income' : 'Expense', main.get(t.mainCategoryId) ?? '',
      cat.get(t.categoryId) ?? 'Uncategorized', shop.get(t.shopId) ?? '', pay.get(t.payMethodId) ?? '',
      round2(t.amount).toFixed(2), t.note ?? '', t.comments ?? '']);
  }
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/**
 * The value of an amount typed as a number or a simple formula: + - * / (also × ÷ −) and brackets, with
 * * and / worked out first. NaN when it is empty, incomplete ("12+") or divides by zero. Never runs code.
 */
export function calcAmount(text) {
  const s = String(text ?? '').replace(/\s+/g, '').replace(/[×xX]/g, '*').replace(/÷/g, '/').replace(/[−–]/g, '-')
    .replace(/,(?=\d{3}(?!\d))/g, '') // 1,234.50
    .replace(/,(?=\d{1,2}(?!\d))/g, '.'); // 12,50 from a keypad with a decimal comma
  const tokens = s.match(/\d+\.?\d*|\.\d+|[-+*/()]/g) ?? [];
  if (!tokens.length || tokens.join('') !== s) return NaN;
  let i = 0;
  const factor = () => {
    const t = tokens[i++];
    if (t === '-') return -factor();
    if (t === '+') return factor();
    if (t === '(') { const v = sum(); return tokens[i++] === ')' ? v : NaN; }
    return t !== undefined && /[\d]/.test(t) ? Number(t) : NaN;
  };
  const product = () => {
    let v = factor();
    while (tokens[i] === '*' || tokens[i] === '/') { const op = tokens[i++]; const r = factor(); v = op === '*' ? v * r : v / r; }
    return v;
  };
  const sum = () => {
    let v = product();
    while (tokens[i] === '+' || tokens[i] === '-') { const op = tokens[i++]; const r = product(); v = op === '+' ? v + r : v - r; }
    return v;
  };
  const v = sum();
  return i === tokens.length && Number.isFinite(v) ? round2(v) + 0 : NaN;
}

/** True when the text is more than a plain (possibly negative) number. */
export const isFormula = (text) => /[-+*/×xX÷−–()]/.test(String(text ?? '').trim().replace(/^[-−–]/, ''));

/** Text search: true when every word typed is somewhere in the text (any order, capitals ignored). */
export function matchesSearch(search, text) {
  const hay = String(text).toLowerCase();
  return String(search ?? '').toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}
