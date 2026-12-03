// Login gate. Only a salted PBKDF2 hash of "username\npassword" is stored here, never the password.
// Note: this runs in the browser, so it keeps casual visitors out but is not server-side security.

export const AUTH = {
  salt: '997f79debbd494543bb3e826ad117fc4',
  hash: 'd4afb6c3e2819e59531f41595d9d46732b3cc1a8925d0210579e4f079b88ab22',
  iterations: 600000,
};

const KEY = 'arul-spending:auth';

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => new Uint8Array(s.match(/../g).map((h) => parseInt(h, 16)));

export async function deriveKey(username, password, { salt = AUTH.salt, iterations = AUTH.iterations } = {}) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(`${username.trim().toLowerCase()}\n${password}`),
    'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unhex(salt), iterations }, base, 256);
  return hex(bits);
}

/** Constant-time comparison of two hex strings. */
export function sameHex(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyCredentials(username, password) {
  return sameHex(await deriveKey(username, password), AUTH.hash);
}

function storedSession() {
  try {
    return localStorage.getItem(KEY) || sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function logout() {
  try {
    localStorage.removeItem(KEY);
    sessionStorage.removeItem(KEY);
  } catch { /* storage blocked */ }
  location.reload();
}

/** Resolves once the user is signed in, showing the login screen if needed. */
export function requireLogin() {
  const saved = storedSession();
  if (saved && sameHex(saved, AUTH.hash)) return Promise.resolve();

  const app = document.querySelector('.app');
  const screen = document.querySelector('#login');
  const form = screen.querySelector('form');
  const error = screen.querySelector('.login-error');
  const submit = form.querySelector('button[type=submit]');
  app.hidden = true;
  screen.hidden = false;
  form.username.focus();

  return new Promise((resolve) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.textContent = '';
      submit.disabled = true;
      submit.textContent = 'Checking…';
      try {
        const key = await deriveKey(form.username.value, form.password.value);
        if (!sameHex(key, AUTH.hash)) {
          error.textContent = 'Wrong username or password.';
          form.password.value = '';
          form.password.focus();
          return;
        }
        (form.remember.checked ? localStorage : sessionStorage).setItem(KEY, key);
        form.reset();
        screen.hidden = true;
        app.hidden = false;
        resolve();
      } catch {
        error.textContent = 'Sign-in needs a secure (https) connection.';
      } finally {
        submit.disabled = false;
        submit.textContent = 'Sign in';
      }
    });
  });
}
