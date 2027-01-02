// Windows "Text size" above 100 %: page px are bigger than screen points, so places given in screen points are scaled
// by the k the shell sends (core.js setSafe, ink.js, host.js). Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const noop = () => {};
const src = (f) => fs.readFileSync(new URL(`../../../jarvis/${f}`, import.meta.url), 'utf8');
const el = () => new Proxy({ style: {}, getContext: () => ({ filter: '' }), classList: { add: noop, remove: noop, toggle: noop } }, { get: (t, k) => (k in t ? t[k] : noop) });
const window = { __TAURI__: { core: { invoke: () => Promise.resolve(true) } } };
const ctx = vm.createContext({
  window, navigator: { platform: 'Win32' }, performance, document: { getElementById: () => null, createElement: el, addEventListener: noop, body: el(), head: el(), hidden: false },
  addEventListener: noop, setTimeout: noop, clearTimeout: noop, clearInterval: noop, setInterval: () => 1, localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
  matchMedia: () => ({ matches: false, addEventListener: noop }), requestAnimationFrame: noop, innerWidth: 1280, innerHeight: 720,
});
vm.runInContext(src('core.js'), ctx);
const R = ctx.Jarvis = window.Jarvis;
vm.runInContext(src('ink.js'), ctx);
vm.runInContext(src('host.js'), ctx);

const at = [];
R.tiles = [{ creature: { agent: { hand: { begin: noop, end: noop, at: (x, y) => at.push([x, y]) } } } }];
const step = (bounds) => { at.length = 0; window.__jarvisHost({ kind: 'hands', step: { bounds } }); return at[0]; };

// 100 %, as before (the shell sends k: 1, an older one sends none).
for (const s of [{ ox: 100, oy: 50, k: 1 }, { ox: 100, oy: 50 }]) {
  window.__jarvisSafe(s);
  assert.equal(R.origin.k, 1);
  assert.deepEqual(Array.from(R.ink.toLocal([300, 250, 40, 20])), [200, 200, 40, 20]);
  assert.deepEqual(step([300, 250, 40, 20]), [220, 210]);
}
// 200 %: half as many page px, for the place and the size.
window.__jarvisSafe({ ox: 100, oy: 50, k: 0.5 });
assert.deepEqual(Array.from(R.ink.toLocal([300, 250, 40, 20])), [100, 100, 20, 10], 'a mark lands on what it points at');
assert.deepEqual(step([300, 250, 40, 20]), [110, 105], 'the hand lands where the click does');
assert.deepEqual(step([2500, 250, 40, 20]), [1210, 105], 'still this screen, though past its width in page px before scaling');
console.log('text scale tests: passed');
