// The Listening page on a processor that can't run voice (#110): the real panel/index.html + panel.js run in a
// linkedom DOM inside node:vm, in its browser preview (sample data), with the state's voice.download set as the
// sidecar sends it. The page gives the reason and offers no download. No browser, no app. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { oldCpu } from '../platform.mjs';

const ROOT = new URL('../../../panel/', import.meta.url);
const WHY = oldCpu({ JARVIS_OLD_CPU: '1' });

async function listening(voice) {
  const html = fs.readFileSync(new URL('index.html', ROOT), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  const w = parseHTML(html);
  const noop = new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : noop), apply: () => noop, construct: () => noop });
  const page = {
    matchMedia: () => ({ matches: true, addEventListener() {} }), innerWidth: 800, innerHeight: 600, devicePixelRatio: 1, Jarvis: noop,
    requestAnimationFrame: () => 0, cancelAnimationFrame() {}, performance, Date, Math, JSON, Promise, Map, Set, setTimeout, clearTimeout, setInterval, clearInterval, URLSearchParams,
    location: { search: '?tab=voice' }, navigator: { platform: 'Win32', userAgent: 'Windows' },
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    fetch: () => Promise.resolve({ json: () => ({ updates: [] }) }), CSS: { escape: (s) => String(s).replace(/["\\]/g, '\\$&') },
    getComputedStyle: () => ({ rowGap: '0', getPropertyValue: () => '' }), document: w.document,
  };
  for (const k of ['Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'Node', 'HTMLElement']) if (k in w.window) page[k] = w.window[k];
  page.window = page; page.self = page;
  page.addEventListener = () => {}; page.removeEventListener = () => {};
  w.window.HTMLCanvasElement.prototype.getContext = () => noop;
  Object.assign(w.window.HTMLElement.prototype, { focus() {}, getClientRects: () => [], getBoundingClientRect: () => ({ top: 0, left: 0, width: 10, height: 10, right: 10, bottom: 10 }), animate: () => ({ finished: Promise.resolve(), cancel() {} }) });
  vm.runInContext(fs.readFileSync(new URL('panel.js', ROOT), 'utf8'), vm.createContext(page));
  // The preview's sample state goes out on a timer: change its voice first.
  const real = page.__panel;
  page.__panel = (m) => real(m.kind === 'state' ? { ...m, state: { ...m.state, voiceMode: 'classic', voice: { ...m.state.voice, mac: false, ready: false, ...voice } } } : m);
  await new Promise((r) => setTimeout(r, 30));
  const pane = w.document.getElementById('pane-voice');
  return { text: pane.textContent, download: !!pane.querySelector('[data-k="voicedl"]') };
}

for (const on of [true, false]) {
  const page = await listening({ on, download: { status: 'error', pct: 0, size: '670 MB', why: WHY } });
  assert.ok(page.text.includes(WHY), `the whole reason, with Voice control ${on ? 'on' : 'off'}`);
  assert.equal(page.download, false, 'and no download that cannot help');
  assert.ok(!/Maintiens .* pour parler|téléchargement a échoué/i.test(page.text), 'nor a hint to hold the keys');
}
// A processor that can run voice still gets the download.
const page = await listening({ on: true, download: { status: 'missing', pct: 0, size: '670 MB', why: null } });
assert.match(page.text, /Nécessite un téléchargement de 670 MB/);
assert.ok(page.download, 'the download link');
console.log('oldcpu-panel: the Listening page says why voice cannot run ok');
process.exit(0); // the page's own timers (the Home page's clock) would keep it running
