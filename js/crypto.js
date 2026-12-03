// AES-GCM encryption for synced data. The key comes from the user's username and password (PBKDF2),
// so GitHub only ever stores ciphertext. DOM-free: works in browsers and in Node for tests.

export const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const unhex = (s) => new Uint8Array(s.match(/../g).map((h) => parseInt(h, 16)));
export const randomHex = (bytes) => hex(crypto.getRandomValues(new Uint8Array(bytes)));

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** 256-bit data key as hex. The "data" prefix keeps it different from the sign-in hash even with the same salt. */
export async function deriveDataKey(username, password, saltHex, iterations = 600000) {
  const base = await crypto.subtle.importKey('raw',
    new TextEncoder().encode(`data\n${username.trim().toLowerCase()}\n${password}`), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unhex(saltHex), iterations }, base, 256);
  return hex(bits);
}

const aesKey = (keyHex, use) => crypto.subtle.importKey('raw', unhex(keyHex), 'AES-GCM', false, [use]);

export async function encryptJSON(value, keyHex) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(keyHex, 'encrypt'),
    new TextEncoder().encode(JSON.stringify(value)));
  return { iv: hex(iv), data: toBase64(new Uint8Array(data)) };
}

/** Throws if the key is wrong or the data was tampered with. */
export async function decryptJSON({ iv, data }, keyHex) {
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unhex(iv) }, await aesKey(keyHex, 'decrypt'), fromBase64(data));
  return JSON.parse(new TextDecoder().decode(plain));
}
