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
