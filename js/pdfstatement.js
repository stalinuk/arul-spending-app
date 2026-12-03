// Finds the transactions in the text of a PDF bank or card statement. Pure functions: the text
// pieces come from js/pdftext.js. Statements differ a lot between banks, so this looks for what
// most of them share: a line that starts with a date and ends with an amount. Whether it is money
// spent or received comes from, in order: CR/DR marks, the column it is in (Withdrawals/Deposits),
// the section it is in ("Deposits and additions", "Purchases"...), the running balance, and the sign.

const round2 = (n) => Math.round(n * 100) / 100;
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MON = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const monthNo = (s) => MONTHS[s.toLowerCase().slice(0, 3)];
const fullYear = (y) => (y == null ? null : y < 100 ? 2000 + y : y);

// ---------- Lines ----------

/** Groups the text pieces of each page into lines of cells (pieces close together), top to bottom. */
export function pdfLines(pages) {
  const lines = [];
  pages.forEach((items, p) => {
    const rows = [];
    for (const it of [...items].sort((a, b) => b.y - a.y || a.x - b.x)) {
      const row = rows.slice(-3).find((r) => Math.abs(r.y - it.y) <= Math.max(2, Math.min(r.h, it.h) * 0.45));
      if (row) row.items.push(it); else rows.push({ y: it.y, h: it.h, items: [it] });
    }
    for (const row of rows) {
      const cells = [];
      for (const it of row.items.sort((a, b) => a.x - b.x)) {
        const last = cells[cells.length - 1];
        const h = it.h || 10;
        const gap = last ? it.x - last.right : Infinity;
        if (last && gap < h * 0.9) {
          last.text += gap > h * 0.12 ? ` ${it.str}` : it.str;
          last.right = Math.max(last.right, it.x + it.w);
        } else {
          cells.push({ text: it.str, x: it.x, right: it.x + it.w });
        }
      }
      const clean = cells.map((c) => ({ ...c, text: c.text.replace(/\s+/g, ' ').trim() })).filter((c) => c.text);
      if (clean.length) lines.push({ page: p + 1, y: row.y, cells: clean, text: clean.map((c) => c.text).join(' ') });
    }
  });
  return lines;
}

// ---------- Amounts ----------

const MONEY_RE = /^([-+−])?\s?(\()?\s?([-−])?\s?\$?\s?(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})\s?(\))?\s?(-|cr|dr)?$/i;

/** "1,234.56", "-$42.50", "($19.99)", "42.50 CR", "42.50-" -> { value, neg, cr, dr }; otherwise null. */
export function parseMoney(text) {
  const m = String(text).trim().match(MONEY_RE);
  if (!m || Boolean(m[2]) !== Boolean(m[6])) return null;
  const value = Number(`${m[4].replace(/,/g, '')}.${m[5]}`);
  const suffix = (m[7] || '').toLowerCase();
  const neg = m[1] === '-' || m[1] === '−' || Boolean(m[3]) || Boolean(m[2]) || suffix === '-';
  return { value, neg, cr: suffix === 'cr', dr: suffix === 'dr', signed: neg || suffix === 'cr' ? -value : value };
}

/** Takes the amounts off the end of a line. Returns { money: [left to right], cells: what is left }. */
function trailingMoney(cells) {
  const rest = cells.map((c) => ({ ...c }));
  const money = [];
  while (rest.length && money.length < 4) {
    const c = rest[rest.length - 1];
    const words = c.text.split(' ');
    let found = null;
    for (const k of [2, 1]) {
      if (words.length < k) continue;
      const m = parseMoney(words.slice(-k).join(' '));
      if (m) { found = { m, keep: words.slice(0, -k).join(' ') }; break; }
    }
    if (!found) break;
    const width = c.right - c.x;
    const keepRight = c.x + (found.keep ? width * ((found.keep.length + 1) / c.text.length) : 0);
    money.unshift({ ...found.m, x: keepRight, right: c.right });
    if (found.keep) { c.text = found.keep; c.right = keepRight; } else rest.pop();
  }
  return { money, cells: rest };
}

// ---------- Dates ----------

const DATE_FORMS = [
  [/^(\d{4})-(\d{1,2})-(\d{1,2})(?![\d])/, (m) => ({ y: +m[1], a: +m[2], b: +m[3], fixed: true })],
  [/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d/.])/, (m) => ({ y: m[3] ? +m[3] : null, a: +m[1], b: +m[2] })],
  [/^(\d{1,2})-(\d{1,2})(?:-(\d{4}|\d{2}))?(?![\d.-])/, (m) => ({ y: m[3] ? +m[3] : null, a: +m[1], b: +m[2] })],
  [/^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})(?![\d.])/, (m) => ({ y: +m[3], a: +m[1], b: +m[2] })],
  [new RegExp(`^${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?(?![\\d])`, 'i'), (m) => ({ y: m[3] ? +m[3] : null, m: monthNo(m[1]), d: +m[2] })],
  [new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?[\\s-]${MON}(?:[\\s-](\\d{4}|\\d{2}))?(?![\\d])`, 'i'), (m) => ({ y: m[3] ? +m[3] : null, m: monthNo(m[2]), d: +m[1] })],
];

/** A date at the very start of `text`: { m, d, y (or null), length, ambiguous }. */
export function leadingDate(text, dayFirst = false) {
  for (const [re, read] of DATE_FORMS) {
    const match = String(text).match(re);
    if (!match) continue;
    const r = read(match);
    let { m, d } = r;
    let ambiguous = false;
    if (m == null) {
      [m, d] = r.fixed || !dayFirst ? [r.a, r.b] : [r.b, r.a];
      ambiguous = !r.fixed && r.a <= 12 && r.b <= 12 && r.a !== r.b;
      if (!r.fixed && m > 12 && d <= 12) [m, d] = [d, m]; // only one reading is possible, e.g. 25/04
    }
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) continue;
    return { m, d, y: fullYear(r.y), length: match[0].length, ambiguous };
  }
  return null;
}

/**
 * The statement's latest full date (with a year), used to give a year to dates like "12/01".
 * Dates more than a year ahead of `today` are ignored.
 */
function referenceDate(lines, dayFirst, today) {
  let best = null;
  const limit = new Date(today.getFullYear() + 1, today.getMonth(), today.getDate());
  const consider = (y, m, d) => {
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 2000)) return;
    const t = new Date(y, m - 1, d);
    if (t <= limit && (!best || t > best)) best = t;
  };
  const patterns = [
    [/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g, (x) => consider(+x[1], +x[2], +x[3])],
    [/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})\b/g, (x) => (dayFirst ? consider(fullYear(+x[3]), +x[2], +x[1]) : consider(fullYear(+x[3]), +x[1], +x[2]))],
    [new RegExp(`\\b${MON}\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, 'gi'), (x) => consider(+x[3], monthNo(x[1]), +x[2])],
    [new RegExp(`\\b(\\d{1,2})\\s+${MON}\\s+(\\d{4})\\b`, 'gi'), (x) => consider(+x[3], monthNo(x[2]), +x[1])],
  ];
  for (const line of lines) for (const [re, use] of patterns) for (const x of line.text.matchAll(re)) use(x);
  return best ?? today;
}

const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

// ---------- Headings ----------

const COLUMN_KINDS = [
  ['debit', /^(withdrawals?|debits?|money out|paid out|charges|subtractions|(withdrawal|debit) amount|amount debited)\b/i],
  ['credit', /^(deposits?|credits?|money in|paid in|receipts|additions|(deposit|credit) amount|amount credited)\b/i],
  ['balance', /^((running|daily|ledger|available) )?(balance|bal\.?)\b/i],
  ['amount', /^(\$ ?)?(transaction )?amount\b/i],
];
const OTHER_HEADINGS = /^(date|trans(action)?\.? date|post(ing|ed)? date|date of transaction|value date|description|details|transaction (description|details)|merchant|payee|reference|transaction)\b/i;

/** Column headings such as "Date | Description | Withdrawals | Deposits | Balance". */
function headerColumns(line) {
  const cols = [];
  let others = 0;
  for (const c of line.cells) {
    const kind = COLUMN_KINDS.find(([, re]) => re.test(c.text))?.[0];
    if (kind) cols.push({ kind, x: c.x, right: c.right, center: (c.x + c.right) / 2 });
    else if (OTHER_HEADINGS.test(c.text)) others++;
  }
  return cols.length && cols.length + others >= 2 ? cols : null;
}

const SECTION_INCOME = /^((deposits?|credits?)( (and|&) (other )?(additions|credits))?|payments?,? (and|&) (other )?credits|other credits|additions|money in|paid in|refunds?|interest (paid|earned))\b/i;
const SECTION_EXPENSE = /^(((electronic|atm (and|&) debit card|other|card) )?withdrawals?( (and|&) other (subtractions|debits))?|debits?|purchases?( (and|&) (other )?(charges|debits|adjustments))?|checks? paid|fees( charged)?|interest charged|charges|money out|paid out|card purchases|electronic payments|other (subtractions|debits))\b/i;

function sectionOf(text) {
  if (text.split(' ').length > 8) return null;
  if (SECTION_INCOME.test(text)) return 'income';
  if (SECTION_EXPENSE.test(text)) return 'expense';
  return null;
}

const NOT_A_TRANSACTION = /^((beginning|ending|opening|closing|previous|new|starting|daily|average|statement)\b.*\bbalance\b|balance\b|total\b|subtotal\b)|\bbalance (forward|brought forward|carried forward)\b/i;
const BALANCE_LINE = /\b(beginning|opening|previous|starting) balance\b|\bbalance (forward|brought forward)\b/i;

// ---------- Statement ----------

/**
 * Turns the text of a PDF statement into statement items, like statementFromRows.
 * options: dayFirst, negativeIs ('expense' | 'income', only for amounts typed by their sign), today.
 */
export function statementFromPdf(pages, { dayFirst = false, negativeIs, today = new Date() } = {}) {
  const lines = pdfLines(pages);
  if (!lines.length) {
    return { error: 'This PDF has no readable text: it may be a scanned picture of a statement. Download the statement as CSV, Excel or OFX from your bank or card website instead.' };
  }
  const ref = referenceDate(lines, dayFirst, today);
  const refY = ref.getFullYear();
  const refM = ref.getMonth() + 1;
  let cols = null;
  let section = null;
  let sectionNo = 0;
  const raw = [];
  const balances = []; // running balances in line order: { bal, item }
  let skipped = 0;
  let ambiguousDates = 0;

  for (const line of lines) {
    const head = headerColumns(line);
    const date = leadingDate(line.text, dayFirst);
    const { money, cells } = trailingMoney(line.cells);
    if (head && !date && !money.length) { cols = head; continue; }
    if (!date) {
      if (!money.length) {
        const s = sectionOf(line.text);
        if (s) { section = s; sectionNo++; }
      } else if (BALANCE_LINE.test(line.text)) {
        balances.push({ bal: money[money.length - 1].signed, item: null });
      }
      continue;
    }
    if (!money.length) continue; // e.g. a date range or heading

    // The description: what is left once the date(s) and amounts are taken off.
    let desc = cells.map((c) => c.text).join(' ').slice(date.length).trim();
    const second = leadingDate(desc, dayFirst);
    if (second) desc = desc.slice(second.length).trim();
    desc = desc.replace(/^[-–:|]\s*/, '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!desc || NOT_A_TRANSACTION.test(desc)) {
      if (desc && BALANCE_LINE.test(desc)) balances.push({ bal: money[money.length - 1].signed, item: null });
      skipped++;
      continue;
    }

    let amountTok;
    let balTok = null;
    if (cols) {
      for (const t of money) {
        const center = (t.x + t.right) / 2;
        t.kind = cols.reduce((best, c) => {
          const dist = Math.min(Math.abs(t.right - c.right), Math.abs(center - c.center));
          return dist < best.dist ? { dist, kind: c.kind } : best;
        }, { dist: Infinity, kind: null }).kind;
      }
      balTok = money.find((t) => t.kind === 'balance') ?? null;
      amountTok = money.find((t) => t.kind === 'debit' || t.kind === 'credit') ?? money.find((t) => t.kind !== 'balance');
      if (!amountTok) { skipped++; continue; }
    } else {
      amountTok = money.length >= 2 ? money[money.length - 2] : money[0];
      balTok = money.length >= 2 ? money[money.length - 1] : null;
    }
    if (!Number.isFinite(amountTok.value)) { skipped++; continue; }

    let type = null;
    let how = null;
    if (amountTok.cr) type = 'income';
    else if (amountTok.dr) type = 'expense';
    else if (amountTok.kind === 'debit') type = 'expense';
    else if (amountTok.kind === 'credit') type = 'income';
    if (!type && section) { type = section; how = 'section'; }

    const m = date.m;
    const y = date.y ?? (m <= refM ? refY : refY - 1);
    if (date.ambiguous || second?.ambiguous) ambiguousDates++;
    const item = { date: iso(y, m, date.d), amount: round2(amountTok.value), neg: amountTok.neg, type, how, sectionNo, description: desc };
    raw.push(item);
    if (balTok) balances.push({ bal: balTok.signed, item });
  }

  // Running balance: each change in balance is the amount spent or received. Statements list
  // either oldest first or newest first, so try both and use whichever explains more lines.
  const fromBalance = (forward) => {
    const out = new Map();
    for (let k = 0; k < balances.length; k++) {
      const cur = balances[k];
      const other = balances[forward ? k - 1 : k + 1];
      if (!cur.item || !other) continue;
      const delta = round2(cur.bal - other.bal);
      if (Math.abs(Math.abs(delta) - cur.item.amount) < 0.005) out.set(cur.item, delta < 0 ? 'expense' : 'income');
    }
    return out;
  };
  const fwd = fromBalance(true);
  const rev = fromBalance(false);
  const byBalance = fwd.size >= rev.size ? fwd : rev;

  // In a section where amounts are mostly positive, a negative one is the opposite (e.g. a return among purchases).
  const sectionSigns = new Map();
  for (const r of raw) {
    if (r.how !== 'section') continue;
    const s = sectionSigns.get(r.sectionNo) ?? { neg: 0, pos: 0 };
    s[r.neg ? 'neg' : 'pos']++;
    sectionSigns.set(r.sectionNo, s);
  }

  const bySign = raw.filter((r) => !r.type && !byBalance.has(r));
  const neg = bySign.filter((r) => r.neg).length;
  const pos = bySign.length - neg;
  const detected = neg >= pos && neg > 0 ? 'expense' : 'income';
  const signIs = negativeIs ?? detected;

  const items = raw.map((r, i) => {
    let { type } = r;
    if (type && r.how === 'section' && r.neg) {
      const s = sectionSigns.get(r.sectionNo);
      if (s.pos > s.neg) type = type === 'expense' ? 'income' : 'expense';
    }
    if (!type) type = byBalance.get(r);
    if (!type) type = r.neg ? signIs : (signIs === 'expense' ? 'income' : 'expense');
    return { row: i + 1, date: r.date, amount: r.amount, type, description: r.description, bankCategory: '' };
  });

  if (!items.length) {
    return { error: 'No transactions were found in this PDF. Each transaction needs a line that starts with a date and ends with an amount. If your bank offers CSV, Excel or OFX downloads, try one of those instead.' };
  }
  return { items, skipped, ambiguousDates, signed: neg > 0, detectedNegative: detected, negativeIs: signIs };
}
