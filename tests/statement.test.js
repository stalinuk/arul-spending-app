import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCSV } from '../js/importer.js';
import {
  knownMerchant, merchantKey, parseOFX, payMethodFromName, possibleDuplicate, splitNewUploads, statementFromRows, suggestDraft,
} from '../js/statement.js';

const brief = (res) => res.items.map((i) => `${i.date} ${i.type} ${i.amount} ${i.description}`);

test('signed Amount column (Chase-style bank/card export): negative = spent', () => {
  const csv = `Transaction Date,Post Date,Description,Category,Type,Amount,Memo
12/01/2026,12/02/2026,WALMART.COM 8009256278,Shopping,Sale,-42.50,
12/03/2026,12/03/2026,Payment Thank You-Mobile,,Payment,500.00,
12/04/2026,12/05/2026,COSTCO WHSE #0123,Groceries,Sale,-210.07,`;
  const res = statementFromRows(parseCSV(csv));
  assert.deepEqual(brief(res), [
    '2026-12-01 expense 42.5 WALMART.COM 8009256278',
    '2026-12-03 income 500 Payment Thank You-Mobile',
    '2026-12-04 expense 210.07 COSTCO WHSE #0123',
  ]);
  assert.equal(res.items[0].bankCategory, 'Shopping');
  assert.equal(res.signed, true);
  assert.equal(res.negativeIs, 'expense');
  // the user can flip the meaning of the sign
  assert.equal(statementFromRows(parseCSV(csv), { negativeIs: 'income' }).items[0].type, 'income');
});

test('separate Debit and Credit columns (Capital One / Citi style)', () => {
  const csv = `Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit
2026-12-01,2026-12-02,1234,WM SUPERCENTER #1234,Merchandise,63.18,
2026-12-05,2026-12-05,1234,CAPITAL ONE AUTOPAY PYMT,Payment/Credit,,250.00`;
  const res = statementFromRows(parseCSV(csv));
  assert.deepEqual(brief(res), ['2026-12-01 expense 63.18 WM SUPERCENTER #1234', '2026-12-05 income 250 CAPITAL ONE AUTOPAY PYMT']);
  assert.equal(res.signed, false);
});

test('card export where charges are positive (Amex style) is detected', () => {
  const csv = `Date,Description,Amount
12/01/2026,COSTCO GAS #0123,45.10
12/02/2026,AMAZON MARKETPLACE,19.99
12/03/2026,AUTOPAY PAYMENT - THANK YOU,-300.00`;
  const res = statementFromRows(parseCSV(csv));
  assert.equal(res.negativeIs, 'income');
  assert.deepEqual(res.items.map((i) => i.type), ['expense', 'expense', 'income']);
});

test('summary lines above the header and balance rows are skipped (Bank of America style)', () => {
  const csv = `Description,,Summary Amt.
Beginning balance as of 11/01/2026,,"1,000.00"
Ending balance as of 11/30/2026,,"900.00"

Date,Description,Amount,Running Bal.
11/01/2026,Beginning balance as of 11/01/2026,,"1,000.00"
11/02/2026,"WAL-MART #5678 DALLAS TX","-100.00","900.00"`;
  const res = statementFromRows(parseCSV(csv));
  assert.deepEqual(brief(res), ['2026-11-02 expense 100 WAL-MART #5678 DALLAS TX']);
  assert.equal(res.skipped, 1);
});

test('unsigned amounts with a Debit/Credit type column', () => {
  const rows = [['Date', 'Description', 'Amount', 'Type'], ['2026-12-01', 'Shop', '10', 'Debit'], ['2026-12-02', 'Salary', '99', 'Credit']];
  assert.deepEqual(statementFromRows(rows).items.map((i) => i.type), ['expense', 'income']);
});

test('day-first dates and Excel serial dates', () => {
  const rows = [['Date', 'Details', 'Money out', 'Money in'], ['03/04/2026', 'A', '5', ''], [46387, 'B', '', '7']];
  const res = statementFromRows(rows, { dayFirst: true });
  assert.deepEqual(res.items.map((i) => i.date), ['2026-04-03', '2026-12-31']);
  assert.equal(res.ambiguousDates, 1);
  assert.match(statementFromRows([['Name', 'Value'], ['x', 1]]).error, /header row/);
});

test('OFX / QFX statements', () => {
  const ofx = `OFXHEADER:100
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261201120000[-5:EST]<TRNAMT>-42.50<FITID>1<NAME>WALMART SUPERCENTER<MEMO>STORE 1234
</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261202<TRNAMT>3600.00<FITID>2<NAME>ACME PAYROLL &amp; CO</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>bad<TRNAMT>-1</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
  const res = parseOFX(ofx);
  assert.deepEqual(brief(res), ['2026-12-01 expense 42.5 WALMART SUPERCENTER STORE 1234', '2026-12-02 income 3600 ACME PAYROLL & CO']);
  assert.equal(res.skipped, 1);
});

test('splitNewUploads skips lines already uploaded but keeps repeated purchases', () => {
  const coffee = { date: '2026-12-01', type: 'expense', amount: 4.5, description: 'COFFEE' };
  const items = [coffee, { ...coffee }, { ...coffee, date: '2026-12-02' }];
  const first = splitNewUploads(items, []);
  assert.equal(first.fresh.length, 3);
  const again = splitNewUploads(items, [{ ...coffee, status: 'moved' }, { ...coffee, status: 'deleted' }]);
  assert.deepEqual([again.fresh.length, again.duplicates], [1, 2]);
  assert.deepEqual(splitNewUploads(items, [{ ...coffee, description: ' coffee ' }]).duplicates, 1);
});

test('merchant keys and known stores', () => {
  assert.equal(merchantKey('WAL-MART #1234 BENTONVILLE AR'), 'wal mart');
  assert.equal(merchantKey('POS DEBIT COSTCO WHSE #0123'), 'costco whse');
  assert.equal(knownMerchant('WM SUPERCENTER #1234'), 'Walmart');
  assert.equal(knownMerchant('Wal-Mart Store'), 'Walmart');
  assert.equal(knownMerchant('COSTCO GAS #123'), 'Costco');
  assert.equal(knownMerchant('TARGET 0001'), null);
});

const state = () => ({
  categories: [{ id: 'c1', type: 'expense', name: 'Groceries' }, { id: 'c2', type: 'expense', name: 'Fuel' }, { id: 'c3', type: 'income', name: 'Salary' }],
  mainCategories: [{ id: 'm1', name: 'Food' }],
  shops: [{ id: 's1', name: 'Supermarket' }, { id: 's2', name: 'Shell' }],
  payMethods: [{ id: 'p1', name: 'Credit Card' }],
  accounts: [{ id: 'a1', name: 'Bank' }],
  transactions: [],
});

test('suggestDraft learns from the last move for the same merchant', () => {
  const s = state();
  s.transactions.push({ id: 't1', type: 'expense', amount: 9, date: '2026-11-01', categoryId: 'c1', mainCategoryId: 'm1', shopId: 's1',
    payMethodId: 'p1', accountId: 'a1', note: 'Weekly groceries', importedFrom: 'WAL-MART #1111 DALLAS TX' });
  const d = suggestDraft({ type: 'expense', amount: 50, date: '2026-12-01', description: 'WAL-MART #2222 AUSTIN TX', accountId: null }, s);
  assert.deepEqual({ ...d }, {
    type: 'expense', amount: 50, date: '2026-12-01', note: 'WAL-MART #2222 AUSTIN TX', categoryId: 'c1',
    mainCategoryId: 'm1', shopId: 's1', payMethodId: 'p1', importedFrom: 'WAL-MART #2222 AUSTIN TX', comments: '',
  });
});

test('suggestDraft without history: shop names, Walmart/Costco and bank categories', () => {
  const s = state();
  const shell = suggestDraft({ type: 'expense', amount: 30, date: '2026-12-01', description: 'SHELL OIL 5744', bankCategory: 'fuel' }, s);
  assert.equal(shell.shopId, 's2');
  assert.equal(shell.categoryId, 'c2');
  assert.equal(shell.note, 'SHELL OIL 5744');
  const costco = suggestDraft({ type: 'expense', amount: 99, date: '2026-12-01', description: 'COSTCO WHSE #0123', payMethodId: 'p1' }, s);
  assert.equal(costco.shopId, 'new:Costco');
  assert.equal(costco.payMethodId, 'p1');
  s.shops.push({ id: 's3', name: 'Costco' });
  assert.equal(suggestDraft({ type: 'expense', amount: 1, date: '2026-12-01', description: 'COSTCO GAS' }, s).shopId, 's3');
  const pay = suggestDraft({ type: 'income', amount: 1, date: '2026-12-01', description: 'WALMART REFUND' }, s);
  assert.equal(pay.shopId, 'new:Walmart'); // income (a refund) can have a shop too
});

test('possibleDuplicate finds a matching transaction within 3 days', () => {
  const txns = [{ id: 'x', type: 'expense', amount: 42.5, date: '2026-12-03' }];
  assert.equal(possibleDuplicate({ type: 'expense', amount: 42.5, date: '2026-12-01' }, txns)?.id, 'x');
  assert.equal(possibleDuplicate({ type: 'expense', amount: 42.5, date: '2026-11-25' }, txns), null);
  assert.equal(possibleDuplicate({ type: 'income', amount: 42.5, date: '2026-12-03' }, txns), null);
});

test('suggestDraft uses the category default main category', () => {
  const s = state();
  s.mainCategories.push({ id: 'm2', name: 'Home' });
  s.categories[0].mainCategoryId = 'm2'; // Groceries -> Home
  const d = suggestDraft({ type: 'expense', amount: 5, date: '2026-12-01', description: 'CORNER STORE', bankCategory: 'Groceries' }, s);
  assert.equal(d.categoryId, 'c1');
  assert.equal(d.mainCategoryId, 'm2');
});

test('suggestDraft applies the best Note rule over other suggestions', () => {
  const s = state();
  s.mainCategories.push({ id: 'home', name: 'Home' });
  s.shops.push({ id: 'costco', name: 'Costco' });
  s.categories.push({ id: 'shop', type: 'expense', name: 'Shopping', mainCategoryId: 'home' });
  s.rules = [
    { id: 'r1', text: 'costco whse', categoryId: 'shop', mainCategoryId: null, shopId: 'costco', payMethodId: null },
    { id: 'r2', text: 'Costco Gas', categoryId: 'c2', mainCategoryId: null, shopId: 'costco', payMethodId: 'p1' },
  ];
  const whse = suggestDraft({ type: 'expense', amount: 99, date: '2026-12-01', description: 'COSTCO WHSE #0382 ST PETERS MO', bankCategory: 'Groceries' }, s);
  assert.deepEqual([whse.categoryId, whse.mainCategoryId, whse.shopId, whse.note], ['shop', 'home', 'costco', 'COSTCO WHSE #0382 ST PETERS MO']);
  const gas = suggestDraft({ type: 'expense', amount: 40, date: '2026-12-01', description: 'COSTCO GAS #0382' }, s);
  assert.deepEqual([gas.categoryId, gas.shopId, gas.payMethodId], ['c2', 'costco', 'p1']);
  const refund = suggestDraft({ type: 'income', amount: 5, date: '2026-12-01', description: 'COSTCO WHSE REFUND' }, s);
  assert.deepEqual([refund.categoryId, refund.mainCategoryId, refund.shopId], ['shop', 'home', 'costco']); // income gets the lists too
});

test('statement uploads keep $0.00 lines', () => {
  const csv = 'Date,Description,Amount\n12/01/2026,COFFEE,-4.50\n12/02/2026,CARD CHECK,0.00\n12/03/2026,REFUND,10.00';
  const res = statementFromRows(parseCSV(csv));
  assert.deepEqual(res.items.map((i) => [i.description, i.type, i.amount]), [['COFFEE', 'expense', 4.5], ['CARD CHECK', 'expense', 0], ['REFUND', 'income', 10]]);
  const dc = statementFromRows(parseCSV('Date,Description,Debit,Credit\n12/01/2026,FEE WAIVED,0.00,\n12/02/2026,SHOP,5.00,'));
  assert.deepEqual(dc.items.map((i) => [i.type, i.amount]), [['expense', 0], ['expense', 5]]);
  const ofx = parseOFX('<OFX><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261201<TRNAMT>0.00<NAME>ZERO</STMTTRN></OFX>');
  assert.deepEqual(ofx.items.map((i) => [i.type, i.amount]), [['expense', 0]]);
});

test('the pay method named in the file name is used', () => {
  const pm = [{ id: 'p1', name: 'CC Arul BOA 4 0769' }, { id: 'p2', name: 'CC Arul BOA 4' }, { id: 'p3', name: 'Cash' }];
  assert.equal(payMethodFromName('CC Arul BOA 4 0769 Nov', pm), 'p1');
  assert.equal(payMethodFromName('cc_arul_boa_4_0769_nov.csv', pm), 'p1');
  assert.equal(payMethodFromName('CC Arul BOA 4 1234 Nov.csv', pm), 'p2'); // longest whole-word match
  assert.equal(payMethodFromName('Cashback report.csv', pm), ''); // "Cash" is not a whole word here
  const state = { transactions: [], categories: [], mainCategories: [], shops: [], payMethods: pm, rules: [] };
  const up = { type: 'expense', amount: 5, date: '2026-11-03', description: 'STARBUCKS 123', source: 'CC Arul BOA 4 0769 Nov.csv', payMethodId: null };
  assert.equal(suggestDraft(up, state).payMethodId, 'p1');
  assert.equal(suggestDraft(up, state).comments, 'File: CC Arul BOA 4 0769 Nov.csv');
  assert.equal(suggestDraft({ ...up, payMethodId: 'p3' }, state).payMethodId, 'p3'); // chosen on upload wins
});

test('Move fills the Note from the line itself, not from an earlier move', () => {
  const s = { transactions: [{ id: 't1', type: 'expense', amount: 30, date: '2026-11-01', categoryId: 'c1', note: 'Kids shoes', importedFrom: 'AMAZON MKTPL*AB12CD' }],
    categories: [{ id: 'c1', name: 'Shopping' }], mainCategories: [], shops: [], payMethods: [], rules: [] };
  const d = suggestDraft({ type: 'expense', amount: 12, date: '2026-12-01', description: 'AMAZON MKTPL*ZZ99   SEATTLE' }, s);
  assert.equal(d.note, 'AMAZON MKTPL*ZZ99 SEATTLE');
  assert.equal(d.categoryId, 'c1'); // the category is still learned
});
