import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makePdf } from './helpers/makepdf.js';
import { pdfTextItems } from '../js/pdftext.js';
import { leadingDate, parseMoney, statementFromPdf } from '../js/pdfstatement.js';

const today = new Date(2026, 11, 2);
const brief = (res) => res.items.map((i) => `${i.date} ${i.type} ${i.amount} ${i.description}`);

// One text line: [x, text] pairs at height y. Amounts are right-aligned at their x like real statements.
const width = (s, size = 9) => s.length * size * 0.5;
const line = (y, ...parts) => parts.map(([x, text, right]) => ({ x: right ? x - width(text) : x, y, text }));
const amt = (x, text) => [x, text, true];
const read = async (pages, opts) => statementFromPdf(await pdfTextItems(makePdf(pages)), { today, ...opts });

test('parseMoney reads the ways statements write amounts', () => {
  assert.deepEqual(parseMoney('1,234.56'), { value: 1234.56, neg: false, cr: false, dr: false, signed: 1234.56 });
  assert.equal(parseMoney('-$42.50').signed, -42.5);
  assert.equal(parseMoney('($19.99)').neg, true);
  assert.equal(parseMoney('42.50 CR').cr, true);
  assert.equal(parseMoney('42.50-').neg, true);
  assert.equal(parseMoney('$ 7.00').value, 7);
  for (const bad of ['12/01', '42.5', '1234', 'Page 2', '(42.50', '12 42.50']) assert.equal(parseMoney(bad), null, bad);
});

test('leadingDate reads month-first, day-first and month-name dates', () => {
  assert.deepEqual(leadingDate('12/01 WALMART'), { m: 12, d: 1, y: null, length: 5, ambiguous: true });
  assert.deepEqual(leadingDate('03/04/26 X', true), { m: 4, d: 3, y: 2026, length: 8, ambiguous: true });
  assert.equal(leadingDate('25/04/2026 X').m, 4); // only one reading is possible
  assert.equal(leadingDate('25/04/2026 X').ambiguous, false);
  assert.deepEqual(leadingDate('Dec 5, 2026 Shop'), { m: 12, d: 5, y: 2026, length: 11, ambiguous: false });
  assert.equal(leadingDate('05 Dec Shop').m, 12);
  assert.equal(leadingDate('2026-12-05 Shop').d, 5);
  assert.equal(leadingDate('12.50 fee'), null);
  assert.equal(leadingDate('Page 1'), null);
});

test('credit card statement (Chase style): sections, signs, a return and years across New Year', async () => {
  const res = await read([[
    ...line(760, [40, 'Opening/Closing Date 12/05/26 - 01/04/27']),
    ...line(740, [40, 'Payment Due Date: 02/01/27'], amt(560, '$25.00')),
    ...line(700, [40, 'Date of Transaction'], [130, 'Merchant Name or Transaction Description'], [520, '$ Amount']),
    ...line(680, [40, 'PAYMENTS AND OTHER CREDITS']),
    ...line(665, [40, '12/20'], [80, 'Payment Thank You-Mobile'], amt(560, '-500.00')),
    ...line(640, [40, 'PURCHASE']),
    ...line(625, [40, '12/28'], [80, 'WALMART.COM 8009256278 AR'], amt(560, '42.50')),
    ...line(610, [40, '12/30'], [80, 'AMAZON MKTPL RETURN'], amt(560, '-19.99')),
    ...line(595, [40, '01/02'], [80, 'COSTCO WHSE #0123 DALLAS TX'], amt(560, '1,210.07')),
    ...line(570, [40, 'Total fees charged in 2026'], amt(560, '$0.00')),
  ]]);
  assert.deepEqual(brief(res), [
    '2026-12-20 income 500 Payment Thank You-Mobile',
    '2026-12-28 expense 42.5 WALMART.COM 8009256278 AR',
    '2026-12-30 income 19.99 AMAZON MKTPL RETURN',
    '2027-01-02 expense 1210.07 COSTCO WHSE #0123 DALLAS TX',
  ]);
});

test('bank statement with Withdrawals / Deposits / Balance columns', async () => {
  const res = await read([[
    ...line(720, [40, 'Date'], [100, 'Description'], [380, 'Withdrawals'], [460, 'Deposits'], [540, 'Balance']),
    ...line(700, [40, '11/30/2026'], [100, 'Beginning Balance'], amt(580, '1,000.00')),
    ...line(685, [40, '12/01/2026'], [100, 'ACME PAYROLL DIR DEP'], amt(500, '3,600.00'), amt(580, '4,600.00')),
    ...line(670, [40, '12/02/2026'], [100, 'WAL-MART #5678 DALLAS TX'], amt(420, '100.00'), amt(580, '4,500.00')),
    ...line(655, [40, '12/03/2026'], [100, 'ZELLE FROM SAM'], amt(500, '25.00'), amt(580, '4,525.00')),
  ]]);
  assert.deepEqual(brief(res), [
    '2026-12-01 income 3600 ACME PAYROLL DIR DEP',
    '2026-12-02 expense 100 WAL-MART #5678 DALLAS TX',
    '2026-12-03 income 25 ZELLE FROM SAM',
  ]);
  assert.equal(res.skipped, 1); // the beginning balance line
  assert.equal(res.signed, false);
});

test('checking statement (Chase style) with positive amounts in Deposits and Withdrawals sections, two pages', async () => {
  const res = await read([[
    ...line(740, [40, 'November 06, 2026 through December 04, 2026']),
    ...line(700, [40, 'DEPOSITS AND ADDITIONS']),
    ...line(685, [40, 'DATE'], [100, 'DESCRIPTION'], [520, 'AMOUNT']),
    ...line(670, [40, '11/14'], [100, 'Acme Corp Payroll PPD ID: 123'], amt(560, '$3,600.00')),
    ...line(655, [40, 'Total Deposits and Additions'], amt(560, '$3,600.00')),
  ], [
    ...line(740, [40, 'ELECTRONIC WITHDRAWALS']),
    ...line(725, [40, 'DATE'], [100, 'DESCRIPTION'], [520, 'AMOUNT']),
    ...line(710, [40, '11/20'], [100, 'Zelle Payment To Landlord 1234'], amt(560, '$1,200.00')),
    ...line(695, [40, '12/01'], [100, 'Card Purchase 11/29 Costco Whse #0123'], amt(560, '210.07')),
    ...line(680, [40, 'FEES']),
    ...line(665, [40, '12/04'], [100, 'Monthly Service Fee'], amt(560, '12.00')),
  ]]);
  assert.deepEqual(brief(res), [
    '2026-11-14 income 3600 Acme Corp Payroll PPD ID: 123',
    '2026-11-20 expense 1200 Zelle Payment To Landlord 1234',
    '2026-12-01 expense 210.07 Card Purchase 11/29 Costco Whse #0123',
    '2026-12-04 expense 12 Monthly Service Fee',
  ]);
});

test('no headings: running balance works out spending and income, newest first', async () => {
  const res = await read([[
    ...line(700, [40, 'Dec 05'], [110, 'GROCERY OUTLET'], amt(450, '30.00'), amt(560, '920.00')),
    ...line(685, [40, 'Dec 04'], [110, 'TAX REFUND'], amt(450, '200.00'), amt(560, '950.00')),
    ...line(670, [40, 'Dec 02'], [110, 'SHELL OIL 5744'], amt(450, '50.00'), amt(560, '750.00')),
    ...line(655, [40, 'Dec 01'], [110, 'Opening balance'], amt(560, '800.00')),
  ]]);
  assert.deepEqual(brief(res), [
    '2026-12-05 expense 30 GROCERY OUTLET',
    '2026-12-04 income 200 TAX REFUND',
    '2026-12-02 expense 50 SHELL OIL 5744',
  ]);
});

test('single signed column with no other clues can be flipped; CR marks win', async () => {
  const pages = [[
    ...line(700, [40, '2026-12-01'], [110, 'COFFEE SHOP'], amt(560, '-4.50')),
    ...line(685, [40, '2026-12-02'], [110, 'BOOK STORE'], amt(560, '-20.00')),
    ...line(670, [40, '2026-12-03'], [110, 'TRANSFER IN'], amt(560, '100.00')),
    ...line(655, [40, '2026-12-04'], [110, 'CASHBACK'], amt(560, '5.00 CR')),
  ]];
  const res = await read(pages);
  assert.deepEqual(res.items.map((i) => i.type), ['expense', 'expense', 'income', 'income']);
  assert.equal(res.signed, true);
  assert.equal(res.negativeIs, 'expense');
  const flipped = await read(pages, { negativeIs: 'income' });
  assert.deepEqual(flipped.items.map((i) => i.type), ['income', 'income', 'expense', 'income']);
});

test('day-first statements and PDFs without transactions', async () => {
  const res = await read([[
    ...line(700, [40, '03/04/2026'], [110, 'TESCO STORES'], amt(560, '-12.00')),
    ...line(685, [40, '04/04/2026'], [110, 'SALARY'], amt(560, '900.00')),
  ]], { dayFirst: true });
  assert.deepEqual(res.items.map((i) => i.date), ['2026-04-03', '2026-04-04']);
  assert.equal(res.ambiguousDates, 1); // 04/04 reads the same either way
  assert.match((await read([[...line(700, [40, 'Thank you for banking with us'])]])).error, /No transactions/);
  assert.match(statementFromPdf([[]]).error, /no readable text/);
});

test('password-protected PDFs ask for the password', async () => {
  const pdf = makePdf([[...line(700, [40, '12/01/2026'], [110, 'COSTCO WHSE #0123'], amt(560, '-99.00'))]], { password: 'open-sesame' });
  await assert.rejects(pdfTextItems(pdf), (err) => err.name === 'PdfPasswordError' && !err.wrong);
  await assert.rejects(pdfTextItems(pdf, 'wrong'), (err) => err.name === 'PdfPasswordError' && err.wrong);
  const res = statementFromPdf(await pdfTextItems(pdf, 'open-sesame'), { today });
  assert.deepEqual(brief(res), ['2026-12-01 expense 99 COSTCO WHSE #0123']);
});
