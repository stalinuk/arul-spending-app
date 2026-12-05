// Sync through a secret GitHub Gist. The Gist holds one file with the whole state, encrypted with
// a key derived from the user's password; the token and key stay on each device (never in backups).

import { decryptJSON, deriveDataKey, encryptJSON, randomHex } from './crypto.js';
import { canonical, mergeStates } from './merge.js';

const CFG_KEY = 'arul-spending:sync';
const API = 'https://api.github.com';
export const FILE = 'arul-spending-data.json';
const DESCRIPTION = 'Arul Spending sync data (encrypted)';

export class SyncError extends Error {
  constructor(message, kind = 'other', resetAt = 0) {
    super(message);
    this.kind = kind;
    this.resetAt = resetAt; // rate limit: when GitHub accepts requests again (ms since 1970)
  }
}

/** A time in US Central time with its zone, e.g. "3:42 PM CST" (CDT in summer). */
export function formatCentral(ms) {
  return new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
}

export function getConfig() {
  try {
    return JSON.parse(localStorage.getItem(CFG_KEY)) || null;
  } catch {
    return null;
  }
}

function setConfig(cfg) {
  if (cfg) localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
  else localStorage.removeItem(CFG_KEY);
}

const patchConfig = (patch) => { const c = getConfig(); if (c) setConfig({ ...c, ...patch }); };

export const isEnabled = () => Boolean(getConfig()?.token);
export const status = { value: 'idle' };

export function disconnect() {
  setConfig(null);
  status.value = 'idle';
}

async function gh(path, token, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(API + path, {
      method,
      cache: 'no-store',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new SyncError('Could not reach GitHub. Check your internet connection.', 'network');
  }
  if (res.status === 401) throw new SyncError('GitHub rejected the token. It may have expired: reconnect sync with a new token.', 'auth');
  if (res.status === 403 || res.status === 429) {
    const limited = res.headers.get('x-ratelimit-remaining') === '0';
    if (limited) {
      const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000; // seconds since 1970
      const resetAt = reset > Date.now() ? reset : 0;
      throw new SyncError(resetAt ? `GitHub rate limit reached. Sync will resume at ${formatCentral(resetAt)}.`
        : 'GitHub rate limit reached. Sync will retry later.', 'rate', resetAt);
    }
    throw new SyncError('The token is not allowed to use Gists. Create one with the "gist" scope.', 'auth');
  }
  if (res.status === 404) throw new SyncError('Not found on GitHub.', 'notfound');
  if (!res.ok) throw new SyncError(`GitHub error ${res.status}. Sync will retry later.`);
  return res.json();
}

async function findGist(token) {
  for (let page = 1; page <= 10; page++) {
    const gists = await gh(`/gists?per_page=100&page=${page}`, token);
    const hit = gists.find((g) => g.files?.[FILE]);
    if (hit) return hit.id;
    if (gists.length < 100) return null;
  }
  return null;
}

async function readEnvelope(token, gistId) {
  const gist = await gh(`/gists/${gistId}`, token);
  const file = gist.files?.[FILE];
  if (!file) return null;
  let text = file.content;
  if (file.truncated) {
    const res = await fetch(file.raw_url, { cache: 'no-store' });
    if (!res.ok) throw new SyncError(`Could not download synced data (${res.status}).`);
    text = await res.text();
  }
  const env = JSON.parse(text);
  if (env?.app !== 'arul-spending' || !env.iv || !env.data || !env.salt) throw new SyncError('The synced file is not in the expected format.');
  return env;
}

async function unlock(env, key) {
  try {
    return await decryptJSON(env, key);
  } catch {
    throw new SyncError('Could not unlock the synced data: it was saved with a different username or password.', 'key');
  }
}

/**
 * Step 1 of connecting: check the token, find (or plan) the Gist and unlock any data in it.
 * Nothing is saved yet; call finishConnect() with the result once the user has chosen what to do.
 */
export async function connect({ token, username, password, verify }) {
  token = String(token || '').trim();
  if (!token) throw new SyncError('Paste your GitHub token.');
  if (!(await verify(username, password))) throw new SyncError('Wrong username or password.');
  const gistId = await findGist(token);
  const env = gistId ? await readEnvelope(token, gistId) : null;
  const salt = env?.salt ?? randomHex(16);
  const key = await deriveDataKey(username, password, salt);
  const remote = env ? await unlock(env, key) : null;
  return { cfg: { token, gistId, salt, key, lastSync: null, error: null }, remote };
}

export function finishConnect(result) {
  setConfig(result.cfg);
}

async function upload(cfg, state) {
  const enc = await encryptJSON(state, cfg.key);
  const content = JSON.stringify({ app: 'arul-spending', format: 1, salt: cfg.salt, ...enc, updated: new Date().toISOString() });
  const files = { [FILE]: { content } };
  if (cfg.gistId) {
    try {
      await gh(`/gists/${cfg.gistId}`, cfg.token, { method: 'PATCH', body: { description: DESCRIPTION, files } });
      return;
    } catch (e) {
      if (e.kind !== 'notfound') throw e; // the Gist was deleted: make a new one
    }
  }
  const gist = await gh('/gists', cfg.token, { method: 'POST', body: { description: DESCRIPTION, public: false, files } });
  patchConfig({ gistId: gist.id });
}

let hooks = null;
let timer = null;
let dueAt = 0;
let running = null;
let again = false;

/** hooks: { getState(): state, applyRemote(state), onStatus(status, error?) } */
export function init(h) {
  hooks = h;
  if (typeof window === 'undefined') return;
  window.addEventListener('online', () => schedule(0));
  document.addEventListener('visibilitychange', () => {
    // Back in the app: fetch what other devices changed. Leaving it: send changes still waiting.
    if (document.visibilityState === 'visible' || timer) schedule(0);
  });
  setInterval(() => { if (document.visibilityState === 'visible') schedule(0); }, INTERVAL);
}

/** How often sync runs while the app is open; changes made in between wait and go together. */
export const INTERVAL = 60 * 1000;

/**
 * Plan a sync in `delay` ms (by default within the next minute). A sync already planned for sooner is
 * kept, so a stream of changes can't keep pushing it back: they all go in that one sync.
 */
export function schedule(delay = INTERVAL) {
  if (!isEnabled() || !hooks) return;
  // Rate limited: wait until GitHub accepts requests again (a few seconds after its reset time).
  const paused = (getConfig()?.pausedUntil ?? 0) - Date.now();
  if (paused > 0) delay = Math.max(delay, paused + 5000);
  const due = Date.now() + delay;
  if (timer && dueAt <= due) return;
  clearTimeout(timer);
  dueAt = due;
  timer = setTimeout(() => { timer = null; syncNow().catch(() => {}); }, delay);
}

function setStatus(value, error) {
  status.value = value;
  hooks?.onStatus?.(value, error);
}

/** Pull, merge, push. Safe to call any time; overlapping calls are folded into one more run. */
export function syncNow() {
  if (!isEnabled() || !hooks) return Promise.resolve();
  if (running) { again = true; return running; }
  clearTimeout(timer); // this run covers any sync that was planned
  timer = null;
  running = (async () => {
    const cfg = getConfig();
    setStatus('syncing');
    try {
      let env = null;
      if (cfg.gistId) {
        env = await readEnvelope(cfg.token, cfg.gistId).catch((e) => { if (e.kind === 'notfound') return null; throw e; });
      }
      const remote = env ? await unlock(env, cfg.key) : null;
      const local = hooks.getState();
      const merged = remote ? mergeStates(local, remote) : local;
      const m = canonical(merged);
      if (!remote || m !== canonical(remote)) await upload(getConfig(), merged);
      if (m !== canonical(local)) hooks.applyRemote(merged);
      patchConfig({ lastSync: Date.now(), error: null, pausedUntil: 0 });
      setStatus('ok');
    } catch (e) {
      patchConfig({ error: e.message, pausedUntil: e.kind === 'rate' ? e.resetAt : 0 });
      setStatus('error', e);
      throw e;
    } finally {
      running = null;
      if (again) { again = false; schedule(300); }
    }
  })();
  return running;
}
