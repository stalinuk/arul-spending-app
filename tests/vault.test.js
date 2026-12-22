import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVault, formatINR, inBoth, keepVault, openEntries, sealEntry, totalBoth, unlockVault } from '../js/vault.js';
import { mergeStates, stampChanges } from '../js/merge.js';

const entry = (title, date = '2026-12-01') => ({ date, title, amount: 5000, notes: 'in the bank', category: 'Gold', main: 'Metals', createdAt: 1 });

test('entries are encrypted, open with the password and not with another one', async () => {
  const { session, record } = await createVault('right one', 'chk');
  const records = [record, await sealEntry(session, 'a', entry('Coins')), await sealEntry(session, 'b', entry('Savings', '2026-12-15'))];
  assert.ok(!/Coins|Savings|5000|Gold/.test(JSON.stringify(records)));
  assert.equal(await unlockVault('wrong one', records), null);
  const { entries, locked } = await openEntries(await unlockVault('right one', records), records);
  assert.deepEqual(entries.map((e) => [e.id, e.title, e.amount]), [['b', 'Savings', 5000], ['a', 'Coins', 5000]]);
  assert.equal(locked, 0);
});

test('two devices that set the password before syncing: both sets open; another password is counted', async () => {
  const one = await createVault('same', 'c1');
  const two = await createVault('same', 'c2');
  const other = await createVault('different', 'c3');
  const records = [one.record, two.record, other.record, await sealEntry(one.session, 'a', entry('A')), await sealEntry(two.session, 'b', entry('B')), await sealEntry(other.session, 'c', entry('C'))];
  const { entries, locked } = await openEntries(await unlockVault('same', records), records);
  assert.deepEqual(entries.map((e) => e.title).sort(), ['A', 'B']);
  assert.equal(locked, 2);
});

test('locked records merge one by one in sync, and deletions carry over', () => {
  const rec = (id, data) => ({ id, salt: 's', iv: 'i', data });
  const start = stampChanges({}, { vault: [rec('a', '1'), rec('b', '1')] }, 100);
  const phone = stampChanges(start, structuredClone({ ...start, vault: [...start.vault, rec('p', '1')] }), 200);
  const laptop = stampChanges(start, structuredClone({ ...start, vault: [{ ...start.vault[1], data: '2' }] }), 300);
  const out = mergeStates(phone, laptop, 400);
  assert.deepEqual(out.vault.map((r) => r.id + r.data).sort(), ['b2', 'p1']);
  // A device still on an older version sends no vault: nothing is lost.
  const { vault, ...older } = laptop;
  assert.equal(mergeStates(phone, { ...older, deleted: {} }, 400).vault.length, 3);
});

test('restoring a backup keeps locked records it does not have', () => {
  const cur = [{ id: 'a', data: 'new', updatedAt: 5 }, { id: 'b', data: 'x', updatedAt: 1 }];
  assert.deepEqual(keepVault(cur, undefined), cur);
  assert.deepEqual(keepVault(cur, [{ id: 'a', data: 'old', updatedAt: 2 }, { id: 'z', data: 'z', updatedAt: 1 }]).map((r) => r.id + r.data).sort(), ['anew', 'bx', 'zz']);
});

test('amounts and totals in USD and INR', () => {
  assert.deepEqual(inBoth(5000, undefined, 92.4), { usd: 5000, inr: 462000 }); // saved before currencies: USD
  assert.deepEqual(inBoth(92400, 'INR', 92.4), { usd: 1000, inr: 92400 });
  assert.deepEqual(inBoth(10, 'INR', undefined), { usd: null, inr: 10 });
  const list = [{ amount: 5000 }, { amount: 92400, currency: 'INR' }, { amount: -500, currency: 'USD' }];
  assert.deepEqual(totalBoth(list, 92.4), { usd: 5500, inr: 508200 });
  assert.deepEqual(totalBoth(list, null), { usd: null, inr: null });
  assert.equal(formatINR(508200), '₹5,08,200.00');
  assert.equal(formatINR(-12345678.5), '-₹1,23,45,678.50');
});

test('the saved rate is not listed as an entry and the newest one is used', async () => {
  const { session, record } = await createVault('pw', 'c');
  const records = [record, await sealEntry(session, 'r1', { check: true, rate: 90, at: 1 }), await sealEntry(session, 'r2', { check: true, rate: 92.4, at: 2 }), await sealEntry(session, 'a', entry('A'))];
  const res = await openEntries(session, records);
  assert.deepEqual([res.entries.length, res.rate.rate, res.locked], [1, 92.4, 0]);
});
