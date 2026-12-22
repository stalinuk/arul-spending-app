import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../css/styles.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const names = [...app.match(/const MULTI_THEMES = \[([^\]]*)\]/)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);

const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const block = (selector) => {
  const at = css.indexOf(`${selector} {`);
  assert.ok(at >= 0, selector);
  return css.slice(at, css.indexOf('}', at));
};
const vars = (text) => Object.fromEntries([...text.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]));

test('many-colour themes: text is readable on every colour, in light and dark mode', () => {
  assert.equal(names.length, 6);
  for (const name of names) {
    const sel = `:root[data-color="${name}"]`;
    const light = vars(block(sel));
    const dark = { ...light, ...vars(block(`${sel}[data-theme="dark"]`)) };
    const board = [...block(sel).match(/--board-bg: ([^;]*);/)[1].matchAll(/#[0-9a-f]{6}/g)].map((m) => m[0]);
    const ok = (a, b, what) => assert.ok(contrast(a, b) >= 4.5, `${name} ${what}: ${contrast(a, b).toFixed(2)}`);
    for (const i of [1, 2, 3, 4, 5, 6, 7]) {
      ok(light[`l${i}`], light[`t${i}`], `row ${i}`);
      ok('#ffffff', light[`l${i}`], `button ${i}`);
      ok(light[`l${i}`], light.surface2, `switch ${i}`);
      ok(dark[`d${i}`], dark[`t${i}`], `dark row ${i}`);
      ok(dark[`d${i}`], dark.surface2, `dark switch ${i}`);
      for (const [mode, v] of [['light', light], ['dark', dark]]) for (const k of ['green', 'red', 'muted', 'text']) ok(v[k], v[`t${i}`], `${mode} ${k} on ${i}`);
      for (const b of board) ok(light[`d${i}`], b, `board ${i}`);
    }
    // The same dark colours whether chosen in Settings or following the phone.
    const inner = (t) => t.slice(t.indexOf('{') + 1).replace(/\s+/g, ' ').trim();
    assert.equal(inner(block(`${sel}:not([data-theme="light"])`)), inner(block(`${sel}[data-theme="dark"]`)));
  }
});
