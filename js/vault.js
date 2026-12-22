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

/** Decrypts the records: { entries: [{ id, ...entry }] newest first, locked: how many this password cannot open }. */
export async function openEntries(session, records) {
  const entries = [];
  let locked = 0;
  for (const r of records) {
    try {
      const entry = await decryptJSON(r, session.keys[r.salt]);
      if (!entry.check) entries.push({ ...entry, id: r.id });
    } catch { locked++; }
  }
  entries.sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt ?? 0) - (a.createdAt ?? 0));
  return { entries, locked };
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
