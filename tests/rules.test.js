import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildXlsx, readXlsx } from '../js/xlsx.js';
import { parseCSV } from '../js/importer.js';
import { applyRuleImport, planRuleImport, rulesSheets, rulesTable } from '../js/rules.js';

const state = () => ({
  categories: [{ id: 'shop', name: 'Shopping', mainCategoryId: 'home' }, { id: 'fuel', name: 'Fuel' }],
  mainCategories: [{ id: 'home', name: 'Home' }],
  shops: [{ id: 'costco', name: 'Costco' }],
  payMethods: [{ id: 'cc', name: 'Credit Card' }],
  rules: [
    { id: 'r1', text: 'Costco Whse', categoryId: 'shop', mainCategoryId: null, shopId: 'costco', payMethodId: null },
    { id: 'r2', text: 'costco gas', categoryId: 'fuel', mainCategoryId: null, shopId: 'costco', payMethodId: 'cc' },
  ],
});
let n = 0;
const uid = () => `new${++n}`;

test('rules export as names, sorted by text, and read back from Excel unchanged', async () => {
  const s = state();
  assert.deepEqual(rulesTable(s), [
    ['Note contains', 'Category', 'Main Category', 'Shop', 'Pay Method'],
    ['costco gas', 'Fuel', '', 'Costco', 'Credit Card'],
    ['Costco Whse', 'Shopping', '', 'Costco', ''],
  ]);
  const rows = await readXlsx(buildXlsx(rulesSheets(s)), 'Rules');
  const plan = planRuleImport(rows, s);
  assert.equal(plan.error, undefined);
  assert.deepEqual([plan.add.length, plan.update.length, plan.unchanged, plan.skipped], [0, 0, 2, 0]);
});

test('importing adds new rules, updates same text ignoring capitals, and creates missing names', () => {
  const s = state();
  const csv = [
    'Note contains,Category,Main Category,Shop,Pay Method',
    'WALMART,shopping,Home,Walmart,Debit Card',
    'COSTCO WHSE,Shopping,Home,Costco,',
    'costco gas,Fuel,,Costco,Credit Card',
    'Target,,,,',
    ',Shopping,,,',
    '',
  ].join('\n');
  const plan = planRuleImport(parseCSV(csv), s);
  assert.deepEqual(plan.add.map((a) => a.text), ['WALMART']);
  assert.deepEqual(plan.update.map((u) => [u.id, u.text]), [['r1', 'COSTCO WHSE']]);
  assert.equal(plan.unchanged, 1);
  assert.equal(plan.skipped, 2);
  assert.deepEqual(plan.newItems, { shops: ['Walmart'], payMethods: ['Debit Card'] });

  assert.equal(applyRuleImport(s, plan, uid), 2);
  const walmart = s.rules.find((r) => r.text === 'WALMART');
  const newShop = s.shops.find((x) => x.name === 'Walmart');
  assert.deepEqual([walmart.categoryId, walmart.mainCategoryId, walmart.shopId], ['shop', 'home', newShop.id]);
  assert.ok(s.payMethods.some((x) => x.name === 'Debit Card' && x.id === walmart.payMethodId));
  assert.deepEqual(s.rules.find((r) => r.id === 'r1'), { id: 'r1', text: 'COSTCO WHSE', categoryId: 'shop', mainCategoryId: 'home', shopId: 'costco', payMethodId: null });
  assert.equal(s.rules.length, 3);
});

test('rule files without the needed columns are refused', () => {
  assert.match(planRuleImport(parseCSV('Date,Amount\n2026-12-01,5'), state()).error, /Note contains/);
  assert.match(planRuleImport(parseCSV('Note contains\nCostco'), state()).error, /Note contains/);
  const sameTwice = planRuleImport(parseCSV('Note contains,Shop\nAmazon,Online\namazon,Amazon'), state());
  assert.deepEqual(sameTwice.add.map((a) => [a.text, a.values.shopId.name]), [['amazon', 'Amazon']]); // last row wins
});

test('importing a row with several texts combines the separate rules for them', () => {
  const s = state();
  s.rules.push({ id: 'r3', text: 'MOTO', categoryId: 'fuel', mainCategoryId: null, shopId: null, payMethodId: 'cc' },
    { id: 'r4', text: 'QT', categoryId: 'fuel', mainCategoryId: null, shopId: null, payMethodId: 'cc' });
  const plan = planRuleImport(parseCSV('Note contains,Category,Pay Method\n"costco gas, Moto, QT, Exxon",Fuel,Credit Card'), s);
  assert.deepEqual([plan.add.length, plan.update.length, plan.combined], [0, 1, 2]);
  assert.equal(plan.update[0].id, 'r2'); // an existing rule is kept and takes in the others
  applyRuleImport(s, plan, uid);
  assert.deepEqual(s.rules.map((r) => [r.id, r.text]), [['r1', 'Costco Whse'], ['r2', 'costco gas, Moto, QT, Exxon']]);
  assert.equal(s.rules[1].shopId, null); // the file's values replace the old ones
  const again = planRuleImport(rulesTable(s), s);
  assert.deepEqual([again.add.length, again.update.length, again.unchanged, again.combined], [0, 0, 2, 0]);
});
