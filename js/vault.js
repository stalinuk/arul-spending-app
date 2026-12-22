// Locked entries (the Assets screen). Each entry is its own encrypted record { id, salt, iv, data } in
// `state.vault`, so sync merges them one by one like transactions and backups only ever hold ciphertext.
// The key comes from the screen's own password and is never stored. DOM-free, for Node tests.
import { decryptJSON, deriveDataKey, encryptJSON, randomHex } from './crypto.js';

const keyFor = (password, salt) => deriveDataKey('vault', password, salt);

/** A new password: returns the session and the record that lets a password be checked later. */
export async function createVault(password, id) {
  const salt = randomHex(16);
  const session = { salt, keys: { [salt]: await keyFor(password, salt) } };
  return { session, record: await sealEntry(session, id, { check: true }) };
}

/** Encrypts an entry into a record. */
export async function sealEntry(session, id, entry) {
  return { id, salt: session.salt, ...await encryptJSON(entry, session.keys[session.salt]) };
}

/**
 * Tries the password on the records: returns the session, or null when it opens none of them.
 * Devices that each set a password before syncing have different salts, so every salt is tried.
 */
export async function unlockVault(password, records) {
  const keys = {};
  let salt = null;
  for (const s of new Set(records.map((r) => r.salt))) {
    const key = await keyFor(password, s);
    for (const r of records.filter((x) => x.salt === s)) {
      try { await decryptJSON(r, key); keys[s] = key; salt ??= s; break; } catch { /* wrong password, or a damaged record: try the next one */ }
    }
  }
  return salt ? { salt, keys } : null;
}

/** Decrypts the records: { entries: [{ id, ...entry }] newest first, locked: how many this password cannot open, rate: the saved USD to INR rate }. */
export async function openEntries(session, records) {
  const entries = [];
  let locked = 0;
  let rate = null;
  for (const r of records) {
    try {
      const entry = await decryptJSON(r, session.keys[r.salt]);
      if (entry.rate && (entry.at ?? 0) > (rate?.at ?? -1)) rate = entry;
      if (!entry.check) entries.push({ ...entry, id: r.id });
    } catch { locked++; }
  }
  entries.sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt ?? 0) - (a.createdAt ?? 0));
  return { entries, locked, rate };
}

/** Keeps every locked record when other data replaces this device's: the newest version of each. */
export function keepVault(current, incoming) {
  const pick = new Map();
  for (const r of [...(incoming ?? []), ...(current ?? [])]) {
    const old = pick.get(r.id);
    if (!old || (r.updatedAt ?? 0) > (old.updatedAt ?? 0)) pick.set(r.id, r);
  }
  return [...pick.values()];
}

/** An amount in both currencies, rounded to cents/paise; null where there is no rate to convert with. */
export function inBoth(amount, currency, rate) {
  const round = (n) => Math.round(n * 100) / 100 + 0;
  if (currency === 'INR') return { usd: rate > 0 ? round(amount / rate) : null, inr: round(amount) };
  return { usd: round(amount), inr: rate > 0 ? round(amount * rate) : null };
}

/** Totals in both currencies (the sums of what the rows show); null when a row has no value. */
export function totalBoth(entries, rate) {
  const all = entries.map((e) => inBoth(e.amount, e.currency, rate));
  const sum = (k) => (all.some((x) => x[k] === null) ? null : Math.round(all.reduce((n, x) => n + x[k], 0) * 100) / 100);
  return { usd: sum('usd'), inr: sum('inr') };
}

/** ₹4,62,000.00: rupees with Indian digit grouping. */
export const formatINR = (n) => `${n < 0 ? '-' : ''}₹${Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Totals per Asset Category ('category') or Asset Main Category ('main'), biggest first; names that differ only
 * in capitals are one group. `share` is the % of all groups above zero; null for loans or without a rate.
 */
export function groupAssets(entries, key, rate) {
  const groups = new Map();
  for (const e of entries) {
    const name = String(e[key] ?? '').trim();
    const k = nameKey(name);
    if (!groups.has(k)) groups.set(k, { name: name || 'Not set', items: [] });
    groups.get(k).items.push(e);
  }
  const list = [...groups.values()].map((g) => ({ name: g.name, count: g.items.length, ...totalBoth(g.items, rate) }));
  const cur = ['usd', 'inr'].find((c) => list.every((g) => g[c] !== null));
  const size = (g) => (cur ? g[cur] : 0);
  const owned = list.reduce((n, g) => n + Math.max(0, size(g)), 0);
  for (const g of list) g.share = size(g) > 0 ? (size(g) / owned) * 100 : null;
  return list.sort((a, b) => size(b) - size(a) || a.name.localeCompare(b.name));
}

/** Sheets for buildXlsx: every asset, then the totals per category and per main category. */
export function assetSheets(entries, rate) {
  const head = (names) => names.map((header) => ({ header }));
  const both = (v) => [{ amount: v.usd }, { amount: v.inr }];
  const total = totalBoth(entries, rate?.rate);
  const summary = (name, title, key) => ({
    name, freeze: true, widths: [26, 10, 18, 20, 10],
    rows: [head([title, 'Assets', 'Amount (USD)', 'Amount (INR)', 'Share %']),
      ...groupAssets(entries, key, rate?.rate).map((g) => [g.name, g.count, ...both(g), g.share === null ? null : { amount: Math.round(g.share * 10) / 10 }]),
      head(['Total']).concat(entries.length, both(total))],
  });
  return [
    {
      name: 'Assets', freeze: true, widths: [12, 30, 16, 10, 18, 20, 22, 22, 44],
      rows: [head(['Date', 'Transaction Title', 'Amount', 'Currency', 'Amount (USD)', 'Amount (INR)', 'Asset Category', 'Asset Main Category', 'Notes']),
        ...entries.map((e) => [{ date: e.date }, e.title, { amount: e.amount }, e.currency ?? 'USD', ...both(inBoth(e.amount, e.currency, rate?.rate)), e.category, e.main, e.notes]),
        [null, { header: 'Total' }, null, null, ...both(total)],
        ...(rate ? [[], [null, '1 USD in INR', rate.rate, null, rate.date]] : [])],
    },
    summary('By Category', 'Asset Category', 'category'),
    summary('By Main Category', 'Asset Main Category', 'main'),
  ];
}

/** How a category name is compared: capitals and spaces around it do not matter. */
export const nameKey = (name) => String(name ?? '').trim().toLowerCase();

/** The names used for 'category' or 'main', once each and sorted: [[key, name]]; ['', 'Not set'] last when some have none. */
export function assetNames(entries, key) {
  const names = new Map();
  for (const e of entries) if (!names.has(nameKey(e[key]))) names.set(nameKey(e[key]), String(e[key] ?? '').trim() || 'Not set');
  return [...names].sort((a, b) => (a[0] === '') - (b[0] === '') || a[1].localeCompare(b[1]));
}

/** Narrows by category and main category (name keys; null = all). */
export const filterAssets = (entries, { category = null, main = null } = {}) => entries
  .filter((e) => (category === null || nameKey(e.category) === category) && (main === null || nameKey(e.main) === main));
