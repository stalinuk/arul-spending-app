import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonical, mergeStates, remapDuplicates, stampChanges } from '../js/merge.js';
import { decryptJSON, deriveDataKey, encryptJSON, randomHex } from '../js/crypto.js';

const base = () => ({
  version: 1,
  settings: { currency: '$' },
  categories: [{ id: 'c1', type: 'expense', name: 'Food' }, { id: 'c2', type: 'expense', name: 'Fuel' }],
  accounts: [],
  mainCategories: [],
  shops: [{ id: 's1', name: 'Market' }],
  payMethods: [],
  transactions: [{ id: 't1', type: 'expense', amount: 5, categoryId: 'c1', date: '2026-12-01' }],
  meta: { settingsAt: 0, order: {} },
  deleted: {},
});

test('stampChanges marks new, edited and deleted records', () => {
  const prev = base();
  const next = structuredClone(prev);
  next.transactions[0].amount = 6;
  next.transactions.push({ id: 't2', type: 'expense', amount: 1, categoryId: 'c2', date: '2026-12-02' });
  next.categories = next.categories.filter((c) => c.id !== 'c2');
  next.settings.currency = '£';
  stampChanges(prev, next, 100);
  assert.equal(next.transactions[0].updatedAt, 100);
  assert.equal(next.transactions[1].updatedAt, 100);
  assert.equal(next.categories[0].updatedAt, undefined); // unchanged
  assert.deepEqual(next.deleted, { c2: 100 });
  assert.equal(next.meta.settingsAt, 100);
  assert.equal(next.meta.order.transactions, 100);
  assert.equal(next.meta.order.shops, undefined);
});

test('mergeStates keeps additions from both sides and the newer edit', () => {
  const a = base();
  const b = base();
  a.transactions.push({ id: 'ta', type: 'expense', amount: 1, date: '2026-12-03', updatedAt: 10 });
  b.transactions.push({ id: 'tb', type: 'income', amount: 2, date: '2026-12-04', updatedAt: 11 });
  a.transactions[0] = { ...a.transactions[0], amount: 7, updatedAt: 20 };
  b.transactions[0] = { ...b.transactions[0], amount: 8, updatedAt: 30 };
  const m = mergeStates(a, b, 1000);
  assert.deepEqual(m.transactions.map((t) => t.id).sort(), ['ta', 'tb', 't1'].sort());
  assert.equal(m.transactions.find((t) => t.id === 't1').amount, 8);
  // both directions give the same records
  const ids = (s) => s.transactions.map((x) => `${x.id}:${x.amount}`).sort();
  assert.deepEqual(ids(m), ids(mergeStates(b, a, 1000)));
  // and merging again with the result changes nothing (devices settle)
  assert.equal(canonical(mergeStates(m, m, 1000)), canonical(m));
  assert.equal(canonical(mergeStates(a, m, 1000)), canonical(m));
});

test('mergeStates applies deletions unless the record was edited afterwards', () => {
  const a = base();
  const b = base();
  a.transactions = [];
  a.deleted = { t1: 50 };
  assert.equal(mergeStates(a, b, 1000).transactions.length, 0);
  b.transactions[0].updatedAt = 60; // edited after the delete
  assert.equal(mergeStates(a, b, 1000).transactions.length, 1);
});

test('mergeStates takes newer settings and newer list order, and prunes old tombstones', () => {
  const a = base();
  const b = base();
  b.settings = { currency: '€' };
  b.meta.settingsAt = 5;
  b.categories = [...b.categories].reverse();
  b.meta.order.categories = 9;
  a.deleted = { old: 1 };
  const m = mergeStates(a, b, 200 * 864e5);
  assert.equal(m.settings.currency, '€');
  assert.deepEqual(m.categories.map((c) => c.id), ['c2', 'c1']);
  assert.deepEqual(m.deleted, {});
});

test('remapDuplicates folds same-named lists into the synced ones', () => {
  const phone = base();
  phone.categories = [{ id: 'p1', type: 'expense', name: 'food ' }, { id: 'p9', type: 'expense', name: 'Pets' }];
  phone.shops = [{ id: 'ps', name: 'MARKET' }];
  phone.transactions = [{ id: 'pt', type: 'expense', amount: 3, categoryId: 'p1', shopId: 'ps', date: '2026-12-05' }];
  const out = remapDuplicates(phone, base());
  assert.deepEqual(out.categories.map((c) => c.id), ['p9']);
  assert.deepEqual(out.shops, []);
  assert.equal(out.transactions[0].categoryId, 'c1');
  assert.equal(out.transactions[0].shopId, 's1');
  assert.equal(phone.transactions[0].categoryId, 'p1'); // input untouched
});

test('encryptJSON round-trips and rejects a wrong key', async () => {
  const salt = randomHex(16);
  const key = await deriveDataKey('User', 'pw', salt, 1000);
  const other = await deriveDataKey('user', 'pw2', salt, 1000);
  assert.equal(await deriveDataKey(' USER ', 'pw', salt, 1000), key);
  const big = { items: Array.from({ length: 5000 }, (_, i) => ({ i, note: `€ note ${i}` })) };
  const enc = await encryptJSON(big, key);
  assert.ok(!enc.data.includes('"note"')); // no plain JSON (letters like "note" can turn up in random base64)
  assert.deepEqual(await decryptJSON(enc, key), big);
  await assert.rejects(decryptJSON(enc, other));
});

// ---- Two devices syncing through a fake GitHub Gist API ----

function fakeGitHub() {
  const gists = new Map();
  let n = 0;
  const json = (status, body) => ({ ok: status < 300, status, headers: new Map(), json: async () => body, text: async () => JSON.stringify(body) });
  return {
    gists,
    fetch: async (url, opts = {}) => {
      if (opts.headers?.Authorization !== 'Bearer good-token') return json(401, {});
      const path = new URL(url).pathname;
      const body = opts.body ? JSON.parse(opts.body) : null;
      if (opts.method === 'POST' && path === '/gists') {
        const id = `g${++n}`;
        gists.set(id, { id, files: Object.fromEntries(Object.entries(body.files).map(([k, v]) => [k, { content: v.content }])) });
        return json(201, gists.get(id));
      }
      if (path === '/gists') return json(200, [...gists.values()]);
      const id = path.split('/')[2];
      if (!gists.has(id)) return json(404, {});
      if (opts.method === 'PATCH') {
        for (const [k, v] of Object.entries(body.files)) gists.get(id).files[k] = { content: v.content };
        return json(200, gists.get(id));
      }
      return json(200, gists.get(id));
    },
  };
}

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

test('two devices stay in step through the Gist, with data encrypted at rest', async () => {
  const gh = fakeGitHub();
  globalThis.fetch = gh.fetch;
  const verify = async (u, p) => u === 'me' && p === 'pw';
  const Sync = await import(`../js/sync.js?${Date.now()}`);

  const devices = { laptop: { store: memoryStorage(), state: base() }, phone: { store: memoryStorage(), state: base() } };
  devices.phone.state.transactions = [];
  let current;
  const use = (name) => { current = devices[name]; globalThis.localStorage = current.store; };
  Sync.init({ getState: () => current.state, applyRemote: (s) => { current.state = s; }, onStatus: () => {} });

  await assert.rejects(Sync.connect({ token: 'bad', username: 'me', password: 'pw', verify }), /rejected the token/);
  await assert.rejects(Sync.connect({ token: 'good-token', username: 'me', password: 'nope', verify }), /Wrong username/);

  use('laptop');
  const first = await Sync.connect({ token: 'good-token', username: 'me', password: 'pw', verify });
  assert.equal(first.remote, null);
  Sync.finishConnect(first);
  await Sync.syncNow();
  assert.equal(gh.gists.size, 1);
  const stored = [...gh.gists.values()][0].files['arul-spending-data.json'].content;
  assert.ok(!stored.includes('Food') && !stored.includes('2026-12-01'), 'gist must not contain readable data');

  use('phone');
  const second = await Sync.connect({ token: 'good-token', username: 'me', password: 'pw', verify });
  assert.equal(second.remote.transactions.length, 1);
  Sync.finishConnect(second);
  current.state = second.remote;
  current.state.transactions.push({ id: 'fromPhone', type: 'expense', amount: 2, date: '2026-12-06', updatedAt: Date.now() });
  await Sync.syncNow();

  use('laptop');
  await Sync.syncNow();
  assert.deepEqual(current.state.transactions.map((t) => t.id).sort(), ['fromPhone', 't1']);
  assert.equal(gh.gists.size, 1);

  // once both devices are in step, further syncs upload nothing
  const content = () => [...gh.gists.values()][0].files['arul-spending-data.json'].content;
  use('phone'); await Sync.syncNow();
  const settled = content();
  use('laptop'); await Sync.syncNow();
  use('phone'); await Sync.syncNow();
  assert.equal(content(), settled);
  assert.deepEqual(current.state.transactions.map((t) => t.id).sort(), ['fromPhone', 't1']);

  // even if the sign-in check were bypassed, a different password cannot unlock the data
  globalThis.localStorage = memoryStorage();
  await assert.rejects(Sync.connect({ token: 'good-token', username: 'me', password: 'other', verify: async () => true }),
    /different username or password/);
});

test('formatCentral shows the time in US Central time with its zone', async () => {
  const { formatCentral } = await import('../js/sync.js');
  assert.equal(formatCentral(Date.UTC(2026, 11, 5, 21, 42)), '3:42 PM CST');
  assert.equal(formatCentral(Date.UTC(2026, 6, 5, 20, 42)), '3:42 PM CDT');
});
