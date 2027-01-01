// Remote access (distance.mjs): who may connect, what each mode allows, and how it turns itself down.
import assert from 'node:assert/strict';
import net from 'node:net';
import { z } from 'zod';
import { createRemote, isTailnet, newCode, startRemote, tailnetAddress, TOTAL_MS } from '../distance.mjs';

// Only Tailscale's own adapter and range.
for (const ip of ['100.64.0.1', '100.127.255.254', '::ffff:100.100.1.2']) assert.ok(isTailnet(ip), ip);
for (const ip of ['100.63.0.1', '100.128.0.1', '192.168.1.5', '127.0.0.1', '::1', '', null, '100.100.1.999', 'x100.100.1.1']) assert.ok(!isTailnet(ip), String(ip));
const v4 = (address) => [{ family: 'IPv4', address }];
assert.equal(tailnetAddress({ 'Wi-Fi': v4('192.168.1.5'), Tailscale: v4('100.101.1.2') }, 'win32'), '100.101.1.2');
assert.equal(tailnetAddress({ 'Mobile 4G': v4('100.101.1.2') }, 'win32'), null, 'a mobile network in the same range is not Tailscale');
assert.equal(tailnetAddress({ Tailscale: v4('169.254.1.1') }, 'win32'), null);
await assert.rejects(startRemote({ tools: [], code: newCode(), mode: () => 'total', address: null }), /Tailscale/);

const ran = [], asked = []; let mode = 'lecture', answer = 'Allow', actions = true, t = 1e6, peer = true, aborted = 0;
const tool = (name, execute) => ({ name, description: name, parameters: z.object({ target: z.string().optional() }), execute: execute ?? (async () => { ran.push(name); return 'ok'; }) });
const code = newCode();
const r = await startRemote({
  tools: [tool('take_screenshot'), tool('read_file'), tool('act_in_app'), tool('open'), tool('remote_access'), tool('forget_fact'), tool('search_files', (a, { signal }) => new Promise((ok, no) => signal.addEventListener('abort', () => { aborted++; no(new Error('stop')); })))],
  code, mode: () => mode, allowActions: () => actions, ask: async (o) => { asked.push(o.placeholder); return answer; }, isYes: (a) => a === 'Allow', address: '127.0.0.1', port: 0, peerOk: () => peer, now: () => t,
});
const post = (body, { auth = `Bearer ${code}`, headers = {}, url = '/mcp', method = 'POST', signal } = {}) => fetch(`http://127.0.0.1:${r.port}${url}`, { method, signal, headers: { ...(auth ? { authorization: auth } : {}), 'content-type': 'application/json', ...headers }, body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined });
const call = async (name) => (await (await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: { target: 'x' } } })).json()).result;
try {
  const init = await (await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })).json(); assert.equal(init.id, 1); assert.ok(init.result.serverInfo);
  assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const names = (await (await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()).result.tools.map((x) => x.name);
  assert.ok(!names.includes('remote_access') && !names.includes('forget_fact'), 'a remote AI can neither widen its own access nor touch the memory');

  // Lecture: looking only.
  assert.ok(!(await call('take_screenshot')).isError); assert.ok((await call('act_in_app')).isError); assert.ok((await call('open')).isError); assert.ok((await call('forget_fact')).isError); assert.deepEqual(ran, ['take_screenshot']); assert.equal(asked.length, 0);
  // Auto: an Allow on this PC each time.
  mode = 'auto'; answer = 'No'; assert.ok((await call('act_in_app')).isError); assert.match(asked[0], /IA à distance veut agir/); answer = 'Allow'; assert.ok(!(await call('act_in_app')).isError); assert.equal(asked.length, 2);
  // Total: no question, but Jarvis's own switch still wins.
  mode = 'total'; assert.ok(!(await call('open')).isError); assert.equal(asked.length, 2); actions = false; assert.ok((await call('open')).isError); actions = true; assert.deepEqual(ran, ['take_screenshot', 'act_in_app', 'open']);

  // Bad requests.
  assert.equal((await post('{nope')).status, 400); assert.equal((await post([])).status, 400); assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { url: '/x' })).status, 404); assert.equal((await post(null, { method: 'GET' })).status, 405);
  assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { headers: { origin: 'https://evil.example' } })).status, 403, 'web pages are refused even with the code');
  const big = await post('"' + 'x'.repeat(300 * 1024) + '"').then((x) => x.status, () => 'cut'); assert.ok(big === 413 || big === 'cut', String(big));
  // Hanging up stops the tool.
  const c = new AbortController(); const gone = post({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'search_files', arguments: {} } }, { signal: c.signal }).catch(() => 'gone'); await new Promise((ok) => setTimeout(ok, 150)); c.abort(); assert.equal(await gone, 'gone'); await new Promise((ok) => setTimeout(ok, 100)); assert.equal(aborted, 1);

  // Wrong codes: refused, then everything is locked for a while, the right code included.
  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
  for (const auth of ['', 'Bearer ', `Bearer ${code}x`, code, 'Bearer nope', 'Basic x', 'Bearer 1', 'Bearer 2']) assert.equal((await post(ping, { auth })).status, 401, auth);
  assert.equal((await post(ping)).status, 429); t += 16 * 60e3; assert.equal((await post(ping)).status, 200);
  // Not a Tailscale peer, or switched off while running: cut without a word.
  peer = false; await assert.rejects(post(ping)); peer = true; mode = 'off'; await assert.rejects(post(ping)); mode = 'lecture'; assert.equal((await post(ping)).status, 200);
} finally { r.close(); }
await assert.rejects(new Promise((ok, no) => net.connect(r.port, '127.0.0.1', ok).on('error', no)), 'closed');

// The switch: saved modes, 'total' never saved and over after two hours, Tailscale coming later, a new code.
{
  const config = {}, store = {}, starts = [], closed = []; let at = null, saves = 0, over = null, tick = null;
  const make = () => createRemote({
    config, saveConfig: () => saves++, secrets: { get: async (k) => store[k] ?? null, set: async (k, v) => { store[k] = v; } }, find: () => at, later: (f, ms) => { assert.equal(ms, TOTAL_MS); over = f; return 1; }, drop: () => { over = null; }, every: (f) => { tick = f; },
    start: async (o) => { starts.push(o.code); return { address: o.address, port: 8929, close: () => closed.push(o.address) }; },
  });
  const s = make(); await s.sync(); assert.equal(s.mode(), 'off'); assert.equal(starts.length, 0, 'off by default, nothing listens'); assert.deepEqual(store, {});
  await s.set('lecture'); assert.match(s.status().error, /Tailscale/); assert.equal(starts.length, 0);
  at = '100.101.1.2'; tick(); await s.sync(); assert.equal(s.status().url, 'http://100.101.1.2:8929/mcp'); assert.equal(s.status().error, ''); assert.equal(starts.length, 1); assert.ok(starts[0].length >= 24);
  await s.set('total'); assert.equal(s.mode(), 'total'); assert.equal(config.remoteMode, 'lecture', 'total is never saved'); over(); assert.equal(s.mode(), 'lecture');
  await s.newCode(); assert.equal(starts.length, 2); assert.notEqual(starts[0], starts[1]); assert.equal(closed.length, 1);
  assert.equal(make().mode(), 'lecture'); await s.set('off'); assert.equal(s.status().url, ''); await assert.rejects(s.set('root'));
  config.remoteMode = 'total'; assert.equal(make().mode(), 'off', 'a hand-edited total is not honoured');
}
console.log('distance tests: passed');
