// Sign in never hangs (mcpsignin.mjs), with gg's real client against a fake server: a sign-in that was taken back opens
// the browser, the callback port is free again however it ends, and a good saved sign-in is never lost. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-signin-test-'));
process.env.HOME = TMP; process.env.USERPROFILE = TMP; delete process.env.JARVIS_DATA_DIR;
fs.mkdirSync(path.join(TMP, '.gg'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));
const { startFakeMcp } = await import('./fakemcpserver.mjs');
const { createMcp } = await import('../mcp.mjs');
const { McpOAuthStore } = await import('@kenkaiiii/ggcoder/mcp');

const port = await new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const free = () => new Promise((r) => { const s = net.createServer(); s.once('error', () => r(false)); s.listen(port, '127.0.0.1', () => s.close(() => r(true))); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kv = new Map(), secrets = { get: async (k) => kv.get(k) ?? null, set: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); } };
const store = new McpOAuthStore();
const m = createMcp({ secrets, paths: {}, callbackPort: port });
const state = (n) => m.status().find((s) => s.name === n)?.state;

const real = globalThis.fetch, hosts = {};
globalThis.fetch = (u, init) => { const at = new URL(String(u?.url ?? u)); return real(hosts[at.origin] ? new URL(at.pathname + at.search, hosts[at.origin]) : u, init); };
// A server that needs a sign-in just to connect. Its answers: ok (which tokens it takes), refresh (what a refresh gets).
const servers = [];
async function server(name, o, more = {}) {
  const origin = `https://${name}.example.com`;
  const s = await startFakeMcp({ origin, lazyAuth: 'register', all: true, ...more, guard: (_, t) => o.ok.has(t), oauth: (f) => (f.get('grant_type') === 'refresh_token' ? o.refresh() : (o.ok.add('new'), [200, { access_token: 'new', token_type: 'Bearer', refresh_token: 'r2' }])) });
  hosts[origin] = s.url; servers.push(s);
  if (!o.never) await store.patch(name, { clientInformation: { client_id: 'c', redirect_uris: [] }, tokens: { access_token: 'old', token_type: 'Bearer', refresh_token: 'r1' } });
  await m.add({ name, url: `${origin}/mcp` });
}
const REVOKED = () => [400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }];
const saved = async (n) => (await store.get(n)).tokens?.refresh_token;
// The browser: opens the page, and a person takes a second or more to sign in there, or doesn't.
let pages = [], shown = [];
const browser = (then = 'code=k', takes = 1200) => (u) => { const at = new URL(u); pages.push(at); if (then) setTimeout(() => real(`${at.searchParams.get('redirect_uri')}?${then}&state=${at.searchParams.get('state')}`).then((r) => r.text()).then((t) => shown.push(t), () => shown.push('nobody there')), takes); };
const within = (p, ms = 8000) => Promise.race([p, sleep(ms).then(() => { throw new Error(`still waiting after ${ms} ms`); })]);
const opened = async (n = 1) => { for (let i = 0; i < 100 && pages.length < n; i++) await sleep(20); assert.equal(pages.length, n, 'the page opened'); };

{ // Taken back: the browser opens, and what comes back from it works.
  await server('revoked', { ok: new Set(), refresh: REVOKED });
  assert.equal(state('revoked'), 'needs-login');
  await within(m.login('revoked', browser()));
  assert.equal(pages.length, 1); assert.match(shown[0], /successful/); assert.equal(state('revoked'), 'connected'); assert.equal(await saved('revoked'), 'r2');
  assert.ok(await free(), 'the port is free after a sign-in that worked');
}
{ // Refused in the browser, then left there: the port is free, and the saved sign-in is as it was.
  pages = [];
  await server('no', { ok: new Set(), refresh: REVOKED });
  await assert.rejects(within(m.login('no', browser('error=access_denied'))), /access_denied/);
  assert.ok(await free(), 'free after a no'); assert.equal(await saved('no'), 'r1');
}
{ // The sign-in service is down for a moment: nothing is thrown away, and once it's back no page is needed.
  pages = [];
  const o = { ok: new Set(), refresh: () => [503, {}] };
  await server('blip', o);
  const p = m.login('blip', browser(null)); p.catch(() => {});
  await opened(); await m.setEnabled('blip', false);
  await assert.rejects(within(p), /switched off/);
  assert.ok(await free(), 'free after it was switched off'); assert.equal(await saved('blip'), 'r1', 'the good sign-in is kept');
  o.refresh = () => (o.ok.add('again'), [200, { access_token: 'again', token_type: 'Bearer', refresh_token: 'r1' }]);
  await m.setEnabled('blip', true);
  assert.equal(state('blip'), 'connected'); assert.equal(pages.length, 1, 'no second page');
}
{ // Refreshed, but still not let in: one page, which stays good for as long as the person takes.
  pages = []; shown = [];
  await server('stale', { ok: new Set(), refresh: () => [200, { access_token: 'useless', token_type: 'Bearer', refresh_token: 'r1' }] });
  await within(m.login('stale', browser('code=k', 3000)));
  assert.equal(pages.length, 1); assert.match(shown[0], /successful/); assert.equal(state('stale'), 'connected'); assert.ok(await free());
}
{ // Asked again while it waits: the same page once more. Another one's Sign in ends it. Stopped from the chat: ended too.
  pages = [];
  await server('one', { ok: new Set(), refresh: REVOKED }); await server('two', { ok: new Set(), refresh: REVOKED });
  const p = m.login('one', browser(null)); p.catch(() => {}); await opened();
  assert.equal(m.login('one', browser(null)), p); await opened(2); assert.equal(pages[1].href, pages[0].href);
  await within(m.login('two', browser()));
  assert.equal(pages.length, 3); assert.equal(state('two'), 'connected'); await assert.rejects(within(p), /another sign-in/i);
  const stop = new AbortController(), q = m.login('one', browser(null), { signal: stop.signal }); q.catch(() => {}); await opened(4); stop.abort();
  await assert.rejects(within(q), /stopped/); assert.ok(await free());
  assert.equal(await saved('one'), 'r1');
}
{ // Removed while it waits: over. What's saved stays as it was: the file is GG Coder's too.
  pages = [];
  const p = m.login('one', browser(null)); p.catch(() => {}); await opened();
  await m.remove('one'); await assert.rejects(within(p), /removed/); assert.ok(await free());
  assert.equal(await saved('one'), 'r1'); assert.equal(await saved('two'), 'r2');
}
{ // Two started together: the later one goes on, and the first says why it didn't.
  pages = [];
  for (const n of ['x', 'y']) await server(n, { ok: new Set(), refresh: REVOKED });
  const p = m.login('x', browser()); p.catch(() => {});
  await within(m.login('y', browser())); await assert.rejects(within(p), /another sign-in/i);
  assert.equal(state('y'), 'connected'); assert.equal(state('x'), 'needs-login');
}
{ // Stopped, switched off or removed before it really began: no page, and nothing left waiting.
  pages = [];
  const over = AbortSignal.abort(), now = new AbortController();
  await assert.rejects(within(m.login('x', browser(null), { signal: over })), /stopped/, 'stopped before it was asked for');
  const p = m.login('x', browser(null), { signal: now.signal }); p.catch(() => {}); now.abort();
  await assert.rejects(within(p), /stopped/, 'in the same moment');
  const q = m.login('x', browser(null)); q.catch(() => {}); await m.setEnabled('x', false);
  await assert.rejects(within(q), /switched off/);
  await m.setEnabled('x', true);
  const r = m.login('x', browser(null)); r.catch(() => {}); await m.remove('x');
  await assert.rejects(within(r), /removed/);
  assert.equal(pages.length, 0); assert.ok(await free());
}
{ // Every answer is slow, the sign-in service's too: however long it takes, one page, and it's the one that counts.
  for (const [name, o] of [['new', { ok: new Set(), never: true, refresh: REVOKED }], ['gone', { ok: new Set(), refresh: REVOKED }]]) {
    pages = []; shown = [];
    const delay = { ms: 0 };
    await server(name, o, { delay });
    delay.ms = 400;
    await within(m.login(name, browser()), 60_000);
    assert.equal(pages.length, 1, name); assert.match(shown[0], /successful/); assert.equal(state(name), 'connected'); assert.ok(await free());
  }
}
{ // The app registration is gone too: it registers again.
  pages = [];
  await server('client', { ok: new Set(), refresh: () => [401, { error: 'invalid_client', error_description: 'The OAuth client was not found.' }] });
  await within(m.login('client', browser()));
  assert.equal(pages.length, 1); assert.equal(pages[0].searchParams.get('client_id'), 'fake-client'); assert.equal(state('client'), 'connected');
}
{ // A good sign-in on a slow server: no page. Switched off or stopped while it connects: that's what it says.
  pages = [];
  const lost = [], hear = (e) => lost.push(e), delay = { ms: 0 };
  process.on('unhandledRejection', hear);
  await server('slow', { ok: new Set(['old']), refresh: REVOKED }, { delay });
  delay.ms = 900;
  await within(m.login('slow', browser()), 20_000); assert.equal(state('slow'), 'connected');
  const stop = new AbortController(), q = m.login('slow', browser(), { signal: stop.signal }); q.catch(() => {}); await sleep(400); stop.abort();
  await assert.rejects(within(q, 20_000), /stopped/);
  const p = m.login('slow', browser()); p.catch(() => {}); await sleep(400); await m.setEnabled('slow', false);
  await assert.rejects(within(p, 20_000), /switched off/); assert.equal(state('slow'), 'off');
  assert.equal(pages.length, 0); assert.ok(await free()); assert.deepEqual(lost, [], 'no failure left unhandled');
  process.off('unhandledRejection', hear);
}
await m.dispose(); for (const s of servers) await s.close();
console.log('mcp sign-in tests: passed');
process.exit(0);
