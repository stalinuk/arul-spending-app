// Note rules import / export (Excel or CSV). Pure functions: no DOM, so everything here is unit tested.
// Values are written as names (category, main category, shop, pay method), so a file can be edited by hand
// and moved between devices; the ids stay inside the app. One rule can hold several texts: "Moto, QT, Exxon".

import { absorbRules, ruleTexts } from './logic.js';

export const RULE_COLUMNS = ['Note contains', 'Category', 'Main Category', 'Shop', 'Pay Method'];

// Rule field -> app list, column header and accepted header spellings.
const FIELDS = [
  { field: 'categoryId', list: 'categories', header: 'Category', icon: '🏷️', names: ['category', 'sub category', 'subcategory'] },
  { field: 'mainCategoryId', list: 'mainCategories', header: 'Main Category', icon: '📂', names: ['main category', 'maincategory', 'main'] },
  { field: 'shopId', list: 'shops', header: 'Shop', icon: '🏪', names: ['shop', 'store', 'merchant'] },
  { field: 'payMethodId', list: 'payMethods', header: 'Pay Method', icon: '💳', names: ['pay method', 'paymethod', 'payment method', 'payment'] },
];
const TEXT_HEADERS = ['note contains', 'when the note contains', 'note', 'text', 'contains', 'rule'];

export const RULE_LIST_LABELS = { categories: 'Categories', mainCategories: 'Main Categories', shops: 'Shops', payMethods: 'Pay Methods' };

const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const tidy = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
export const quoteTexts = (text) => ruleTexts(text).map((t) => `“${t}”`).join(', ');

/** Rows for a CSV file or spreadsheet: a header row, then one row per rule, sorted by text. */
export function rulesTable(state) {
  const name = (list, id) => (state[list] ?? []).find((x) => x.id === id)?.name ?? '';
  const rules = [...(state.rules ?? [])].sort((a, b) => a.text.localeCompare(b.text));
  return [RULE_COLUMNS, ...rules.map((r) => [r.text, ...FIELDS.map((f) => name(f.list, r[f.field]))])];
}

/** Sheets for buildXlsx: Rules (with dropdowns for the lists) and Lists. */
export function rulesSheets(state) {
  const [head, ...rows] = rulesTable(state);
  const lists = FIELDS.map((f) => (state[f.list] ?? []).map((x) => x.name));
  const listRows = [FIELDS.map((f) => ({ header: f.header }))];
  for (let i = 0; i < Math.max(0, ...lists.map((l) => l.length)); i++) listRows.push(lists.map((l) => l[i] ?? null));
  const last = Math.max(500, rows.length + 200);
  const col = (i) => String.fromCharCode(65 + i);
  const validations = lists.map((l, i) => (l.length ? {
    sqref: `${col(i + 1)}2:${col(i + 1)}${last}`,
    range: `Lists!$${col(i)}$2:$${col(i)}$${l.length + 1}`,
    error: 'This value is not in the list. Click Yes to keep it: it will be added to the app when you import.',
  } : null)).filter(Boolean);
  return [
    { name: 'Rules', freeze: true, widths: [30, 22, 18, 18, 16], rows: [head.map((h) => ({ header: h })), ...rows], validations },
    { name: 'Lists', freeze: true, widths: [22, 18, 18, 16], rows: listRows },
  ];
}

/**
 * Works out what importing these rows would do. A row sharing a text with a rule in the app (ignoring capitals)
 * updates that rule, others are added; other rules holding the same texts give them up (and are deleted if left
 * with none), which is how rules get combined. Names not in the app's lists are created on import.
 * Returns { error } or { add, update, unchanged, combined, skipped, newItems: { list: [names] } }.
 */
export function planRuleImport(rows, state) {
  let headIdx = -1;
  let map = null;
  for (let i = 0; i < Math.min(rows.length, 10) && !map; i++) {
    const cells = (rows[i] ?? []).map(norm);
    const text = cells.findIndex((c) => TEXT_HEADERS.includes(c));
    if (text < 0) continue;
    const found = { text };
    for (const f of FIELDS) {
      const c = cells.findIndex((h) => f.names.includes(h));
      if (c >= 0 && c !== text) found[f.field] = c;
    }
    if (FIELDS.some((f) => found[f.field] != null)) { map = found; headIdx = i; }
  }
  if (!map) return { error: 'Could not find a header row with a "Note contains" column and at least one of Category, Main Category, Shop or Pay Method. Export your rules to see the layout.' };

  const byName = Object.fromEntries(FIELDS.map((f) => [f.list, new Map((state[f.list] ?? []).map((x) => [norm(x.name), x.id]))]));
  const newItems = Object.fromEntries(FIELDS.map((f) => [f.list, new Map()]));
  const seen = new Map();
  let skipped = 0;
  for (const row of rows.slice(headIdx + 1)) {
    const text = ruleTexts(row?.[map.text]).join(', ');
    const values = {};
    for (const f of FIELDS) {
      const name = map[f.field] == null ? '' : tidy(row[map[f.field]]);
      if (!name) { values[f.field] = null; continue; }
      const id = byName[f.list].get(norm(name));
      if (id) values[f.field] = { id };
      else {
        if (!newItems[f.list].has(norm(name))) newItems[f.list].set(norm(name), name);
        values[f.field] = { name };
      }
    }
    if (!text || FIELDS.every((f) => !values[f.field])) { if (text || row?.some((c) => tidy(c))) skipped++; continue; }
    seen.set(norm(text), { text, values }); // a later row with the same text wins
  }
  const add = [];
  const update = [];
  const combined = new Set();
  let unchanged = 0;
  for (const item of seen.values()) {
    const mine = new Set(ruleTexts(item.text).map(norm));
    const overlap = (state.rules ?? []).filter((r) => ruleTexts(r.text).some((t) => mine.has(norm(t))));
    if (!overlap.length) { add.push(item); continue; }
    const old = overlap.find((r) => norm(r.text) === norm(item.text)) ?? overlap[0];
    overlap.filter((r) => r !== old).forEach((r) => combined.add(r.id));
    const same = overlap.length === 1 && old.text === item.text
      && FIELDS.every((f) => (old[f.field] ?? null) === (item.values[f.field]?.id ?? null));
    if (same) unchanged++;
    else update.push({ ...item, id: old.id });
  }
  return {
    add, update, unchanged, combined: combined.size, skipped,
    newItems: Object.fromEntries(FIELDS.map((f) => [f.list, [...newItems[f.list].values()]]).filter(([, v]) => v.length)),
  };
}

/** Applies a plan from planRuleImport to state (creating missing list items). Returns the number of rules changed. */
export function applyRuleImport(state, plan, uid) {
  const created = new Map();
  const resolve = (f, ref) => {
    if (!ref) return null;
    if (ref.id) return ref.id;
    const key = `${f.list}|${norm(ref.name)}`;
    if (!created.has(key)) {
      const id = uid();
      state[f.list].push(f.list === 'categories' ? { id, name: ref.name, icon: f.icon, budget: 0 } : { id, name: ref.name, icon: f.icon });
      created.set(key, id);
    }
    return created.get(key);
  };
  const record = (item) => ({ text: item.text, ...Object.fromEntries(FIELDS.map((f) => [f.field, resolve(f, item.values[f.field])])) });
  const absorb = (id, item) => { state.rules = absorbRules(state.rules, id, ruleTexts(item.text)).rules; };
  for (const item of plan.update) {
    const r = state.rules.find((x) => x.id === item.id);
    if (r) { Object.assign(r, record(item)); absorb(r.id, item); }
  }
  for (const item of plan.add) {
    const id = uid();
    state.rules.push({ id, ...record(item) });
    absorb(id, item);
  }
  return plan.add.length + plan.update.length;
}
