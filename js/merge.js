// Record-level merging so two devices can change data independently without losing anything.
// Each record carries `updatedAt`; deletions leave tombstones in `state.deleted` ({ id: time }).
// `state.meta` holds when the settings and each list's order last changed. Pure functions only.

export const COLLECTIONS = ['categories', 'accounts', 'transactions', 'mainCategories', 'shops', 'payMethods', 'uploads'];
const TOMBSTONE_DAYS = 180;

const withoutStamp = (r) => {
  const { updatedAt, ...rest } = r;
  return JSON.stringify(rest);
};
const sameOrder = (a, b) => a.length === b.length && a.every((x, i) => x.id === b[i].id);

/** Compares `next` with the previously saved `prev` and stamps what changed. Mutates and returns `next`. */
export function stampChanges(prev, next, now = Date.now()) {
  next.meta = { settingsAt: 0, ...(next.meta || {}) };
  next.meta.order = { ...(next.meta.order || {}) };
  next.deleted = { ...(next.deleted || {}) };
  for (const key of COLLECTIONS) {
    const before = new Map((prev?.[key] ?? []).map((r) => [r.id, r]));
    const list = next[key] ?? [];
    const ids = new Set();
    for (const r of list) {
      ids.add(r.id);
      const old = before.get(r.id);
      if (!old || withoutStamp(old) !== withoutStamp(r)) r.updatedAt = now;
    }
    for (const id of before.keys()) if (!ids.has(id)) next.deleted[id] = now;
    if (!sameOrder(prev?.[key] ?? [], list)) next.meta.order[key] = now;
  }
  if (JSON.stringify(prev?.settings ?? {}) !== JSON.stringify(next.settings ?? {})) next.meta.settingsAt = now;
  return next;
}

// Newer wins; on an exact tie pick deterministically so every device makes the same choice.
const newer = (a, b) => {
  const ta = a.updatedAt ?? 0;
  const tb = b.updatedAt ?? 0;
  if (ta !== tb) return ta > tb ? a : b;
  return JSON.stringify(a) >= JSON.stringify(b) ? a : b;
};

export function mergeStates(local, remote, now = Date.now()) {
  const cutoff = now - TOMBSTONE_DAYS * 864e5;
  const deleted = {};
  for (const src of [remote.deleted, local.deleted]) {
    for (const [id, t] of Object.entries(src || {})) if (t >= cutoff) deleted[id] = Math.max(deleted[id] || 0, t);
  }
  const out = { ...local, version: 1, meta: { settingsAt: 0, order: {} }, deleted };
  for (const key of COLLECTIONS) {
    const l = local[key] ?? [];
    const r = remote[key] ?? [];
    const lo = local.meta?.order?.[key] ?? 0;
    const ro = remote.meta?.order?.[key] ?? 0;
    // The synced copy's order wins ties, so devices settle on one order instead of re-uploading.
    const [base, other] = ro >= lo ? [r, l] : [l, r];
    const pick = new Map();
    for (const rec of [...l, ...r]) pick.set(rec.id, pick.has(rec.id) ? newer(pick.get(rec.id), rec) : rec);
    const seen = new Set(base.map((x) => x.id));
    const ids = [...base.map((x) => x.id), ...other.map((x) => x.id).filter((id) => !seen.has(id))];
    out[key] = [...new Set(ids)]
      .map((id) => pick.get(id))
      .filter((rec) => !(deleted[rec.id] >= (rec.updatedAt ?? 0)));
    out.meta.order[key] = Math.max(lo, ro);
  }
  const ls = local.meta?.settingsAt ?? 0;
  const rs = remote.meta?.settingsAt ?? 0;
  const lj = JSON.stringify(local.settings ?? {});
  const rj = JSON.stringify(remote.settings ?? {});
  out.settings = (rs > ls || (rs === ls && rj > lj)) ? remote.settings : local.settings;
  out.meta.settingsAt = Math.max(ls, rs);
  return out;
}

/** A stable string for comparing two states regardless of key order. */
export function canonical(s) {
  const sortKeys = (o) => Object.fromEntries(Object.entries(o || {}).sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify({
    settings: sortKeys(s.settings),
    meta: { settingsAt: s.meta?.settingsAt ?? 0, order: sortKeys(s.meta?.order) },
    deleted: sortKeys(s.deleted),
    ...Object.fromEntries(COLLECTIONS.map((k) => [k, (s[k] ?? []).map(sortKeys)])),
  });
}

const FIELDS = {
  categories: 'categoryId', accounts: 'accountId', mainCategories: 'mainCategoryId', shops: 'shopId', payMethods: 'payMethodId',
};

/**
 * When a device first joins sync, its own default lists have different ids from the synced ones.
 * Items with the same name (and type, for categories) are folded into the synced item and
 * this device's transactions are pointed at it. Returns a new state; `local` is unchanged.
 */
export function remapDuplicates(local, remote) {
  const out = structuredClone(local);
  for (const [coll, field] of Object.entries(FIELDS)) {
    const keyOf = (x) => `${coll === 'categories' ? `${x.type}|` : ''}${String(x.name).trim().toLowerCase()}`;
    const remoteIds = new Set((remote[coll] ?? []).map((x) => x.id));
    const remoteByKey = new Map((remote[coll] ?? []).map((x) => [keyOf(x), x.id]));
    const map = new Map();
    out[coll] = (out[coll] ?? []).filter((x) => {
      if (remoteIds.has(x.id) || !remoteByKey.has(keyOf(x))) return true;
      map.set(x.id, remoteByKey.get(keyOf(x)));
      return false;
    });
    if (map.size) out.transactions.forEach((t) => { if (map.has(t[field])) t[field] = map.get(t[field]); });
  }
  return out;
}
