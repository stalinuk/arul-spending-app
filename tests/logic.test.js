import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../js/logic.js';

const ref = new Date(2026, 9, 14); // Wed 14 Oct 2026

test('periodRange covers each period type', () => {
  assert.deepEqual(L.periodRange('monthly', 0, ref), { start: '2026-10-01', end: '2026-10-31', label: 'October 2026' });
  assert.deepEqual(L.periodRange('monthly', 4, ref), { start: '2027-02-01', end: '2027-02-28', label: 'February 2027' });
  assert.deepEqual(L.periodRange('yearly', -1, ref), { start: '2025-01-01', end: '2025-12-31', label: '2025' });
  assert.deepEqual(L.periodRange('quarterly', 0, ref), { start: '2026-10-01', end: '2026-12-31', label: 'Q4 2026' });
  assert.deepEqual(L.periodRange('quarterly', 1, ref), { start: '2027-01-01', end: '2027-03-31', label: 'Q1 2027' });
  const w = L.periodRange('weekly', 0, ref);
  assert.equal(w.start, '2026-10-12'); // Monday
  assert.equal(w.end, '2026-10-18');
  assert.equal(L.periodRange('weekly', 0, new Date(2026, 9, 18)).start, '2026-10-12'); // Sunday stays in the same week
  assert.deepEqual(L.periodRange('all', 3, ref), { start: null, end: null, label: 'All Time' });
});

const cats = [
  { id: 'food', type: 'expense', name: 'Food' },
  { id: 'fuel', type: 'expense', name: 'Fuel' },
  { id: 'pay', type: 'income', name: 'Salary' },
];
const txns = [
  { id: 1, type: 'income', amount: 1000, categoryId: 'pay', date: '2026-10-01', accountId: 'a' },
  { id: 2, type: 'expense', amount: 10.1, categoryId: 'food', date: '2026-10-02', accountId: 'a' },
  { id: 3, type: 'expense', amount: 20.2, categoryId: 'food', date: '2026-10-20', accountId: 'b' },
  { id: 4, type: 'expense', amount: 50, categoryId: 'fuel', date: '2026-09-30', accountId: 'a' },
  { id: 5, type: 'expense', amount: 5, categoryId: null, date: '2026-10-05', accountId: 'a' },
];

test('summarize totals and sorts categories', () => {
  const oct = L.visibleTransactions(txns, L.periodRange('monthly', 0, ref));
  const s = L.summarize(oct, cats);
  assert.equal(s.income, 1000);
  assert.equal(s.expense, 35.3);
  assert.equal(s.balance, 964.7);
  assert.deepEqual(s.expenseByCategory.map((c) => [c.name, c.amount]), [['Food', 30.3], ['Uncategorized', 5]]);
  assert.deepEqual(s.incomeByCategory.map((c) => c.name), ['Salary']);
});

test('visibleTransactions filters future transactions', () => {
  const r = L.periodRange('monthly', 0, ref);
  assert.equal(L.visibleTransactions(txns, r, { hideFuture: true, today: '2026-10-14' }).length, 3);
});

test('carryOverBalance sums everything before the period', () => {
  assert.equal(L.carryOverBalance(txns, L.periodRange('monthly', 0, ref)), -50);
  assert.equal(L.carryOverBalance(txns, L.periodRange('monthly', 1, ref)), 914.7);
  assert.equal(L.carryOverBalance(txns, L.periodRange('all')), 0);
});

test('budgetFactor scales monthly budgets', () => {
  assert.equal(L.budgetFactor('yearly'), 12);
  assert.equal(L.budgetFactor('monthly'), 1);
  assert.equal(L.budgetFactor('all'), null);
});

test('formatMoney', () => {
  assert.equal(L.formatMoney(188987.981), '$188,987.98');
  assert.equal(L.formatMoney(-5, '£'), '-£5.00');
  assert.equal(L.formatMoney(38616.88, '$', { sign: true }), '+$38,616.88');
  assert.equal(L.formatMoney(0, '$', { sign: true }), '$0.00');
});

test('formatDateLong', () => {
  assert.equal(L.formatDateLong('2026-12-31'), 'Thu, 31 Dec 2026');
});

test('sortTransactions', () => {
  assert.deepEqual(L.sortTransactions(txns, 'date-desc').map((t) => t.id), [3, 5, 2, 1, 4]);
  assert.deepEqual(L.sortTransactions(txns, 'amount-asc').map((t) => t.id), [5, 2, 3, 4, 1]);
});

test('cashFlow buckets', () => {
  const year = L.cashFlow(txns, L.periodRange('yearly', 0, ref), 'yearly');
  assert.equal(year.length, 12);
  assert.deepEqual(year[9], { key: '2026-10', label: 'Oct', income: 1000, expense: 35.3 });
  assert.equal(year[8].expense, 50);
  const month = L.cashFlow(txns, L.periodRange('monthly', 0, ref), 'monthly');
  assert.equal(month.length, 31);
  assert.equal(month[19].expense, 20.2);
  const week = L.cashFlow(txns, L.periodRange('weekly', 0, ref), 'weekly');
  assert.deepEqual(week.map((b) => b.label), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  assert.deepEqual(L.cashFlow(txns, L.periodRange('all'), 'all').map((b) => b.key), ['2026']);
  assert.deepEqual(L.cashFlow([], L.periodRange('all'), 'all'), []);
});

test('toCSV escapes quotes, commas and formulas, and includes the extra lists', () => {
  const csv = L.toCSV([
    { type: 'expense', amount: 3, categoryId: 'food', accountId: 'a', date: '2026-10-01', note: 'Lunch, "big"', comments: 'Team lunch\nwith clients', mainCategoryId: 'm', shopId: 's', payMethodId: 'p' },
    { type: 'income', amount: 1, categoryId: 'x', accountId: null, date: '2026-10-02', note: '=SUM(A1)' },
  ], cats, {
    mainCategories: [{ id: 'm', name: 'Food & Drink' }], shops: [{ id: 's', name: 'Corner Shop' }], payMethods: [{ id: 'p', name: 'Debit Card' }],
  });
  const lines = csv.trim().split('\r\n');
  assert.equal(lines[0], 'Date,Type,Main Category,Category,Shop,Pay Method,Amount,Note,Comments');
  assert.ok(csv.includes('3.00,"Lunch, ""big""","Team lunch\nwith clients"\r\n'));
  assert.equal(lines.at(-1), "2026-10-02,Income,,Uncategorized,,,1.00,'=SUM(A1),");
});

test('groupTotals sums by a list field and collects unknown ids as Not set', () => {
  const shops = [{ id: 's1', name: 'Market', icon: '🛒' }, { id: 's2', name: 'Online', icon: '🌐' }];
  const rows = L.groupTotals([
    { amount: 10, shopId: 's1' }, { amount: 5.55, shopId: 's1' }, { amount: 30, shopId: 's2' },
    { amount: 2, shopId: null }, { amount: 1, shopId: 'deleted' },
  ], 'shopId', shops);
  assert.deepEqual(rows.map((r) => [r.name, r.amount]), [['Online', 30], ['Market', 15.55], ['Not set', 3]]);
});

test('auth hashing matches Node PBKDF2 and the stored hash is well-formed', async () => {
  const { createHash, pbkdf2Sync } = await import('node:crypto');
  const { deriveKey, sameHex, AUTH } = await import('../js/auth.js');
  assert.match(AUTH.hash, /^[0-9a-f]{64}$/);
  assert.match(AUTH.salt, /^[0-9a-f]{32}$/);
  const salt = createHash('md5').update('test').digest('hex');
  const expected = pbkdf2Sync('someone\nsecret', Buffer.from(salt, 'hex'), 1000, 32, 'sha256').toString('hex');
  assert.equal(await deriveKey('  SomeOne ', 'secret', { salt, iterations: 1000 }), expected);
  assert.ok(sameHex(expected, expected));
  assert.ok(!sameHex(expected, expected.replace(/.$/, (c) => (c === '0' ? '1' : '0'))));
});

test('addMonths keeps the day, or the last day of a shorter month', () => {
  assert.equal(L.addMonths('2026-12-15', 1), '2027-01-15');
  assert.equal(L.addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(L.addMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(L.addMonths('2026-03-31', -1), '2026-02-28');
  assert.equal(L.addMonths('2026-05-31', 13), '2027-06-30');
});

test('mergeSameNameCategories folds an expense and an income category with the same name', () => {
  const s = {
    categories: [{ id: 'e', type: 'expense', name: 'Interest' }, { id: 'f', type: 'expense', name: 'Fuel' }, { id: 'i', type: 'income', name: ' interest ', budget: 50 }],
    transactions: [{ id: 't1', categoryId: 'i' }, { id: 't2', categoryId: 'f' }],
  };
  assert.equal(L.mergeSameNameCategories(s), true);
  assert.deepEqual(s.categories.map((c) => c.id), ['e', 'f']);
  assert.equal(s.categories[0].budget, 50);
  assert.deepEqual(s.transactions.map((t) => t.categoryId), ['e', 'f']);
  assert.equal(L.mergeSameNameCategories(s), false);
});

test('findRule ignores capitals and prefers the longest matching text', () => {
  const rules = [{ id: 'c', text: 'Costco' }, { id: 'g', text: 'costco  GAS' }, { id: 'w', text: 'walmart' }];
  assert.equal(L.findRule(rules, 'COSTCO WHSE #0382 ST PETERS MO').id, 'c');
  assert.equal(L.findRule(rules, 'Costco Gas #0382').id, 'g');
  assert.equal(L.findRule(rules, 'WALMART SUPERCENTER').id, 'w');
  assert.equal(L.findRule(rules, 'Target'), null);
  assert.equal(L.findRule(rules, ''), null);
  assert.equal(L.findRule(undefined, 'Costco'), null);
});

test('a rule can hold several texts separated by commas', () => {
  assert.deepEqual(L.ruleTexts(' Moto, QT,,  exxon , moto '), ['Moto', 'QT', 'exxon']);
  const rules = [{ id: 'fuel', text: 'Moto, QT, Exxon, Costco Gas' }, { id: 'c', text: 'Costco' }];
  assert.deepEqual(L.matchRule(rules, 'EXXONMOBIL 4471'), { rule: rules[0], text: 'Exxon' });
  assert.equal(L.findRule(rules, 'COSTCO GAS #12').id, 'fuel');
  assert.equal(L.findRule(rules, 'COSTCO WHSE').id, 'c');
});

test('absorbRules moves texts into one rule and drops rules left empty', () => {
  const rules = [{ id: 'a', text: 'Moto' }, { id: 'b', text: 'QT, Shell' }, { id: 'keep', text: 'Costco Gas' }, { id: 'z', text: 'Target' }];
  const res = L.absorbRules(rules, 'keep', ['costco gas', 'MOTO', 'qt']);
  assert.deepEqual(res.rules.map((r) => [r.id, r.text]), [['b', 'Shell'], ['keep', 'Costco Gas'], ['z', 'Target']]);
  assert.deepEqual(res.removed.map((r) => r.id), ['a']);
  assert.deepEqual(res.trimmed.map((r) => r.id), ['b']);
});

test('compareRange and comparePeriods give months and years to compare', () => {
  assert.deepEqual(L.compareRange('month', '2026-02'), { start: '2026-02-01', end: '2026-02-28', label: 'Feb 2026' });
  assert.deepEqual(L.compareRange('year', '2025'), { start: '2025-01-01', end: '2025-12-31', label: '2025' });
  const today = new Date(2026, 11, 3);
  assert.deepEqual(L.comparePeriods('month', [{ date: '2026-09-15' }, { date: '2026-11-02' }], today), ['2026-12', '2026-11', '2026-09']);
  // A mistyped year or a broken date does not crowd out the months in use.
  assert.deepEqual(L.comparePeriods('month', [{ date: '2206-03-01' }, { date: '12/01/2026' }, { date: '2026-10-05' }], today), ['2206-03', '2026-12', '2026-11', '2026-10']);
  assert.deepEqual(L.comparePeriods('month', [], today), ['2026-12', '2026-11']);
  assert.deepEqual(L.comparePeriods('year', [{ date: '2024-05-01' }], today), ['2026', '2025', '2024']);
  assert.deepEqual(L.comparePeriods('year', [], today), ['2026', '2025']);
  // Future transactions add future periods, unless future transactions are hidden.
  const future = [{ date: '2027-02-10' }, { date: '2026-11-30' }];
  assert.deepEqual(L.comparePeriods('year', future, today), ['2027', '2026', '2025']);
  assert.deepEqual(L.comparePeriods('month', future, today), ['2027-02', '2026-12', '2026-11']);
  assert.deepEqual(L.comparePeriods('year', future, today, { hideFuture: true }), ['2026', '2025']);
  assert.equal(L.compareKey('month', today), '2026-12');
  assert.equal(L.compareKey('year', today), '2026');
});

test('compareTotals puts two periods side by side with the change', () => {
  const cats = [{ id: 'g', name: 'Groceries' }, { id: 'f', name: 'Fuel' }, { id: 'e', name: 'Eating Out' }];
  const a = [{ categoryId: 'g', amount: 100 }, { categoryId: 'f', amount: 50 }, { categoryId: null, amount: 10 }];
  const b = [{ categoryId: 'g', amount: 120 }, { categoryId: 'e', amount: 30 }, { categoryId: 'g', amount: 5.5 }];
  const { rows, total } = L.compareTotals(a, b, 'categoryId', cats, 'Uncategorized');
  assert.deepEqual(rows.map((r) => [r.name, r.a, r.b, r.diff, r.pct]), [
    ['Groceries', 100, 125.5, 25.5, 25.5],
    ['Fuel', 50, 0, -50, -100],
    ['Eating Out', 0, 30, 30, null],
    ['Uncategorized', 10, 0, -10, -100],
  ]);
  assert.deepEqual(total, { a: 160, b: 155.5, diff: -4.5, pct: -2.81 });
});

test('bulkDeleteTargets: all or after a date, never transactions marked keep', () => {
  const txns = [
    { id: 'a', date: '2026-11-28' }, { id: 'b', date: '2026-11-29' }, { id: 'c', date: '2026-11-30' },
    { id: 'd', date: '2026-12-15', keep: true }, { id: 'e', date: '2027-01-02', keep: false }, { id: 'f', date: '2026-01-01', keep: true },
  ];
  assert.deepEqual(L.bulkDeleteTargets(txns).map((t) => t.id), ['a', 'b', 'c', 'e']);
  assert.deepEqual(L.bulkDeleteTargets(txns, { after: '2026-11-29' }).map((t) => t.id), ['c', 'e']);
  assert.deepEqual(L.bulkDeleteTargets(txns, { after: '2027-06-01' }), []);
});

test('summarize: biggest amounts first and balance from sizes, even with negative amounts', () => {
  const t = (type, amount, categoryId) => ({ type, amount, categoryId, date: '2026-12-01' });
  const s = L.summarize([t('expense', -20, 'a'), t('expense', -500, 'b'), t('expense', -80, 'c'), t('income', 600, 'd')],
    [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }, { id: 'd', name: 'D' }]);
  assert.deepEqual(s.expenseByCategory.map((c) => c.amount), [-500, -80, -20]);
  assert.equal(s.balance, 0);
  assert.equal(L.summarize([t('expense', 100, 'a'), t('income', 100, 'd')], []).balance, 0);
});

test('compareTotals: the change compares sizes when amounts are negative', () => {
  const t = (amount, categoryId) => ({ type: 'expense', amount, categoryId, date: '2026-12-01' });
  const { rows, total } = L.compareTotals([t(-300, 'r'), t(-100, 'f')], [t(-500, 'r'), t(-80, 'f')], 'categoryId', [{ id: 'r', name: 'Rent' }, { id: 'f', name: 'Fuel' }]);
  assert.deepEqual(rows.map((r) => [r.name, r.a, r.b, r.diff, r.pct]), [['Rent', -300, -500, 200, 66.67], ['Fuel', -100, -80, -20, -20]]);
  assert.deepEqual([total.diff, total.pct], [180, 45]);
});

test('calcAmount works out simple formulas', () => {
  for (const [text, value] of [['12.5', 12.5], ['-20', -20], ['0', 0], ['12+8', 20], ['100 - 25.50', 74.5], ['3*4.25', 12.75], ['100/3', 33.33],
    ['10+2*3', 16], ['20/4/5', 1], ['10-3-2', 5], ['(10+2)*3', 36], ['5*-2', -10], ['12×2÷3−1', 7], ['.5+.25', 0.75], ['0.1+0.2', 0.3],
    ['1,234.50+1', 1235.5], ['12,50', 12.5]]) assert.equal(L.calcAmount(text), value, text);
  for (const bad of ['', ' ', '12+', '*5', '5/0', '1..2', '(1+2', '1+2)', 'abc', 'alert(1)', '2 3+', null]) assert.ok(Number.isNaN(L.calcAmount(bad)), String(bad));
  assert.deepEqual(['12', '-12', '12+1', '-12+1', '12+'].map(L.isFormula), [false, false, true, true, true]);
});

test('matchesSearch finds every word in any order', () => {
  const text = 'COSTCO GAS #0123 Transport $45.10';
  for (const s of ['', '  ', 'costco gas', 'gas  costco', 'gas', '45.10 trans']) assert.ok(L.matchesSearch(s, text), s);
  for (const s of ['costco food', 'gasx', 'tcos']) assert.ok(!L.matchesSearch(s, text), s);
});
