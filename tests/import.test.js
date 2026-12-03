import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildXlsx, crc32, isoToSerial, readXlsx, serialToISO, unzip } from '../js/xlsx.js';
import { applyImport, parseAmount, parseCSV, parseDate, parseType, planImport, workbookSheets } from '../js/importer.js';

const state = () => ({
  categories: [
    { id: 'c1', type: 'expense', name: 'Groceries' }, { id: 'c2', type: 'expense', name: 'Fuel' },
    { id: 'c3', type: 'income', name: 'Salary' },
  ],
  accounts: [{ id: 'a1', name: 'Bank Account' }],
  mainCategories: [{ id: 'm1', name: 'Food' }],
  shops: [{ id: 's1', name: 'Supermarket' }],
  payMethods: [{ id: 'p1', name: 'Debit Card' }],
  transactions: [{ id: 't0', type: 'expense', amount: 10, categoryId: 'c1', date: '2026-11-01', note: 'Milk' }],
});

let n = 0;
const uid = () => `new${++n}`;

test('crc32 and date serials', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.equal(isoToSerial('2026-12-31'), 46387);
  assert.equal(serialToISO(46387), '2026-12-31');
  assert.equal(serialToISO(46387.75), '2026-12-31'); // time of day ignored
});

test('parseDate handles serials, ISO, slashes and month names', () => {
  assert.deepEqual(parseDate(46387), { iso: '2026-12-31', ambiguous: false });
  assert.equal(parseDate('2026-12-31').iso, '2026-12-31');
  assert.equal(parseDate('2026/1/5 10:30').iso, '2026-01-05');
  assert.deepEqual(parseDate('12/01/2026'), { iso: '2026-12-01', ambiguous: true });
  assert.equal(parseDate('12/01/2026', true).iso, '2026-01-12');
  assert.deepEqual(parseDate('31/12/2026'), { iso: '2026-12-31', ambiguous: false });
  assert.equal(parseDate('12/31/26').iso, '2026-12-31');
  assert.equal(parseDate('Thu, 31 Dec 2026').iso, '2026-12-31');
  assert.equal(parseDate('Dec 31, 2026').iso, '2026-12-31');
  assert.equal(parseDate('2026-02-30'), null);
  assert.equal(parseDate('soon'), null);
});

test('parseAmount and parseType', () => {
  assert.equal(parseAmount('$1,234.50'), 1234.5);
  assert.equal(parseAmount('(12.00)'), -12);
  assert.equal(parseAmount('-£5'), -5);
  assert.equal(parseAmount('12,50'), 12.5);
  assert.ok(Number.isNaN(parseAmount('abc')));
  assert.equal(parseType(''), 'expense');
  assert.equal(parseType(' Income '), 'income');
  assert.equal(parseType('credit'), 'income');
  assert.equal(parseType('refund?'), null);
});

test('parseCSV handles quotes, newlines, separators and the formula guard', () => {
  assert.deepEqual(parseCSV('﻿a,b\r\n"x, ""y""","line1\nline2"\r\n'), [['a', 'b'], ['x, "y"', 'line1\nline2']]);
  assert.deepEqual(parseCSV('Date;Amount\n2026-01-01;5'), [['Date', 'Amount'], ['2026-01-01', '5']]);
  assert.deepEqual(parseCSV("Note\n'=SUM(A1)"), [['Note'], ['=SUM(A1)']]);
});

test('planImport matches columns and names, flags problems and duplicates', () => {
  const rows = [
    ['My export'], // a title row above the header is fine
    ['Notes', 'Amount ($)', 'Category', 'TYPE', 'Store', 'Payment Method', 'Date', 'Main Category', 'Account'],
    ['Weekly shop', '42.50', 'groceries', 'Expense', 'Supermarket', 'Debit Card', '2026-12-01', 'food', 'Bank Account'],
    ['Pay', 3600, 'Salary', 'Income', 'Ignored shop', '', 46387, '', ''],
    ['', '', '', '', '', '', '', '', ''],
    ['Milk', 10, 'Groceries', '', '', '', '2026-11-01', '', ''], // already in the app
    ['', 'x', 'Fuel', 'Expense', '', '', '2026-12-02', '', ''],
    ['', 5, 'Fuel', 'Refund', '', '', '2026-12-02', '', ''],
    ['', 5, 'Fuel', '', '', '', 'someday', '', ''],
    ['Vet', '-80', 'Pets', '', 'Pet Shop', 'Cash', '12/03/2026', 'Animals', ''],
  ];
  const plan = planImport(rows, state());
  assert.equal(plan.error, undefined);
  assert.equal(plan.rows.length, 3);
  assert.equal(plan.duplicates, 1);
  assert.deepEqual(plan.errors, [
    'Row 7: amount "x" is missing or not a number',
    'Row 8: type "Refund" should be Expense or Income',
    'Row 9: date "someday" not recognised',
  ]);
  assert.equal(plan.ambiguousDates, 1);
  assert.deepEqual(plan.totals, { expense: -37.5, income: 3600, expenseCount: 2, incomeCount: 1 }); // the -80 vet bill keeps its sign
  assert.deepEqual(plan.dateRange, ['2026-12-01', '2026-12-31']);
  const [shop, pay, vet] = plan.rows;
  assert.deepEqual(shop.refs, { categoryId: { id: 'c1' }, mainCategoryId: { id: 'm1' }, shopId: { id: 's1' }, payMethodId: { id: 'p1' } });
  assert.deepEqual(pay.refs.shopId, { name: 'Ignored shop' }); // income can have a shop too
  assert.equal(vet.amount, -80);
  assert.equal(vet.date, '2026-12-03');
  assert.deepEqual(plan.newItems.categories, [{ name: 'Pets' }]);
  // categories are shared: income can use any of them
  const shared = planImport([['Date', 'Type', 'Amount', 'Category'], ['2026-12-05', 'Income', 20, 'Groceries']], state());
  assert.deepEqual(shared.rows[0].refs.categoryId, { id: 'c1' });
  assert.deepEqual(shared.newItems.categories, []);
  assert.deepEqual(plan.newItems.shops.map((x) => x.name), ['Ignored shop', 'Pet Shop']);
  assert.deepEqual(plan.newItems.payMethods.map((x) => x.name), ['Cash']);

  const strict = planImport(rows, state(), { createMissing: false, skipDuplicates: false, dayFirst: true });
  assert.equal(strict.rows.length, 4);
  assert.equal(strict.rows.find((r) => r.note === 'Vet').refs.categoryId, null);
  assert.equal(strict.rows.find((r) => r.note === 'Vet').date, '2026-03-12');

  assert.match(planImport([['a', 'b'], [1, 2]], state()).error, /header row/);
});

test('applyImport adds transactions and creates each new value once', () => {
  const s = state();
  const rows = [
    ['Date', 'Amount', 'Category', 'Shop'],
    ['2026-12-01', 5, 'Pets', 'Pet Shop'],
    ['2026-12-02', 6, 'pets', 'pet shop'],
  ];
  const added = applyImport(s, planImport(rows, s), uid);
  assert.equal(added, 2);
  assert.equal(s.categories.filter((c) => c.name.toLowerCase() === 'pets').length, 1);
  assert.equal(s.shops.length, 2);
  const [a, b] = s.transactions.slice(-2);
  assert.equal(a.categoryId, b.categoryId);
  assert.equal(a.shopId, b.shopId);
  assert.equal(a.type, 'expense');
  // importing the same rows again adds nothing
  assert.equal(planImport(rows, s).rows.length, 0);
});

test('sample workbook round-trips through the xlsx writer and reader', async () => {
  const s = state();
  const bytes = buildXlsx(workbookSheets(s, [], { sample: true, today: new Date(2026, 11, 2) }));
  const z = unzip(bytes);
  assert.ok(z.names.includes('xl/worksheets/sheet3.xml'));
  const sheet1 = new TextDecoder().decode(await z.read('xl/worksheets/sheet1.xml'));
  assert.match(sheet1, /<formula1>Lists!\$A\$2:\$A\$4<\/formula1>/);
  assert.match(sheet1, /<formula1>&quot;Expense,Income&quot;<\/formula1>/);

  const rows = await readXlsx(bytes);
  assert.deepEqual(rows[0], ['Date', 'Type', 'Amount', 'Category', 'Main Category', 'Shop', 'Pay Method', 'Note', 'Comments']);
  assert.deepEqual(rows[1], [isoToSerial('2026-11-30'), 'Expense', 42.5, 'Groceries', 'Food', 'Supermarket', 'Debit Card', 'Weekly shop', 'Bought extra for the weekend party']);
  assert.equal(planImport(rows, s).rows[0].comments, 'Bought extra for the weekend party');
  const lists = await readXlsx(bytes, 'lists');
  assert.deepEqual(lists.map((r) => r[0]), ['Category', 'Groceries', 'Fuel', 'Salary']);

  const plan = planImport(rows, s);
  assert.equal(plan.rows.length, 3);
  assert.deepEqual(plan.errors, []);
  assert.equal(Object.values(plan.newItems).flat().length, 0);
});

test('export workbook keeps all fields and re-imports as duplicates', async () => {
  const s = state();
  s.transactions.push({ id: 't1', type: 'expense', amount: 7.25, categoryId: 'c2', mainCategoryId: 'm1', shopId: 's1', payMethodId: 'p1', accountId: 'a1', date: '2026-12-05', note: 'Tom & "Jerry" <3' });
  const rows = await readXlsx(buildXlsx(workbookSheets(s, s.transactions)));
  assert.deepEqual(rows[2].slice(1), ['Expense', 7.25, 'Fuel', 'Food', 'Supermarket', 'Debit Card', 'Tom & "Jerry" <3']);
  const plan = planImport(rows, s);
  assert.equal(plan.duplicates, 2);
  assert.equal(plan.rows.length, 0);
});

test('reader handles shared strings, deflate compression and sparse cells like real Excel files', async () => {
  const deflate = async (text) => {
    const stream = new Blob([new TextEncoder().encode(text)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  };
  const files = {
    'xl/workbook.xml': '<x:workbook xmlns:x="a" xmlns:r="b"><x:sheets><x:sheet name="Data" sheetId="1" r:id="rId7"/></x:sheets></x:workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId7" Type="t/worksheet" Target="/xl/worksheets/data.xml"/>'
      + '<Relationship Id="rId8" Type="t/sharedStrings" Target="strings.xml"/></Relationships>',
    'xl/strings.xml': '<sst><si><t>Date</t></si><si><t>Amount</t></si><si><r><t>Fish </t></r><r><t xml:space="preserve">&amp; chips</t></r></si></sst>',
    'xl/worksheets/data.xml': '<x:worksheet><x:sheetData><x:row r="2"><x:c r="A2" t="s"><x:v>0</x:v></x:c><x:c r="C2" t="s"><x:v>1</x:v></x:c></x:row>'
      + '<x:row r="3"><x:c r="A3" s="1"><x:v>46387</x:v></x:c><x:c r="C3"><x:v>9.5</x:v></x:c><x:c r="D3" t="s"><x:v>2</x:v></x:c><x:c r="E3" t="b"><x:v>1</x:v></x:c></x:row></x:sheetData></x:worksheet>',
  };
  // Build a ZIP whose entries are deflated (method 8), as Excel does.
  const { zipStore } = await import('../js/xlsx.js');
  const stored = zipStore(Object.entries(files).map(([name, data]) => ({ name, data })));
  const parts = [];
  const central = [];
  let offset = 0;
  const enc = new TextEncoder();
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = enc.encode(name);
    const raw = enc.encode(text);
    const comp = await deflate(text);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(8, 8, true); lv.setUint32(14, crc32(raw), true);
    lv.setUint32(18, comp.length, true); lv.setUint32(22, raw.length, true); lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    const cen = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(10, 8, true); cv.setUint32(16, crc32(raw), true);
    cv.setUint32(20, comp.length, true); cv.setUint32(24, raw.length, true); cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true); cen.set(nameBytes, 46);
    parts.push(local, comp); central.push(cen); offset += local.length + comp.length;
  }
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  const count = Object.keys(files).length;
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, count, true); ev.setUint16(10, count, true);
  ev.setUint32(12, central.reduce((a, c) => a + c.length, 0), true); ev.setUint32(16, offset, true);
  const all = [...parts, ...central, end];
  const zip = new Uint8Array(all.reduce((a, p) => a + p.length, 0));
  let p = 0;
  for (const part of all) { zip.set(part, p); p += part.length; }

  const expected = [[], ['Date', '', 'Amount'], [46387, '', 9.5, 'Fish & chips', true]];
  assert.deepEqual(await readXlsx(zip), expected);
  assert.deepEqual(await readXlsx(stored), expected);
  await assert.rejects(readXlsx(new TextEncoder().encode('not a zip at all, just some text')), /not an Excel/);
});

test('applyImport fills the main category from the category default when the file has none', () => {
  const s = state();
  s.categories[1].mainCategoryId = 'm1'; // Fuel -> Food (just for the test)
  const plan = planImport([['Date', 'Type', 'Amount', 'Category', 'Main Category'], ['2026-12-05', 'Expense', 20, 'Fuel', ''], ['2026-12-06', 'Income', 9, 'Fuel', '']], s);
  applyImport(s, plan, uid);
  const [exp, inc] = s.transactions.slice(-2);
  assert.equal(exp.mainCategoryId, 'm1');
  assert.equal(inc.mainCategoryId, 'm1'); // income gets the default too
});

test('import keeps zero and negative amounts as they are', () => {
  const plan = planImport([
    ['Date', 'Type', 'Amount', 'Category'],
    ['2026-12-01', 'Expense', '-20.00', 'Groceries'],
    ['2026-12-02', 'Expense', 0, 'Fuel'],
    ['2026-12-03', 'Income', '(15.50)', 'Salary'],
    ['2026-12-04', 'Expense', 'abc', 'Fuel'],
  ], state());
  assert.deepEqual(plan.rows.map((r) => [r.type, r.amount]), [['expense', -20], ['expense', 0], ['income', -15.5]]);
  assert.deepEqual(plan.errors, ['Row 5: amount "abc" is missing or not a number']);
});
