// Jarvis's tools for outside Claude Code / Codex (external.mjs + mcp-external.mjs): the relay's error when Jarvis
// isn't there, the token check, the tool allowlist and the Allow prompt with the caller's name.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-external-'));
const dataDir = path.join(tmp, 'Jarvis', 'Data');
fs.mkdirSync(dataDir, { recursive: true });
const relay = fileURLToPath(new URL('../mcp-external.mjs', import.meta.url));
const { startExternal, OFF_MESSAGE } = await import('../external.mjs');

// Runs the relay with the given lines on stdin; resolves with the parsed replies once `want` have arrived.
function viaRelay(lines, want) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [relay], { env: { ...process.env, JARVIS_DATA_DIR: tmp }, stdio: ['pipe', 'pipe', 'inherit'] });
    const got = []; let buf = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error(`timeout, got ${JSON.stringify(got)}`)); }, 10000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c) => {
      buf += c;
      for (let i; (i = buf.indexOf('\n')) >= 0;) { got.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); }
      if (got.length >= want) { clearTimeout(timer); child.stdin.end(); child.kill(); resolve(got); }
    });
    for (const l of lines) child.stdin.write(`${JSON.stringify(l)}\n`);
  });
}
const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', clientInfo: { name: 'claude-code' } } };

// 1. Jarvis not running (no discovery file): the client stays connected, and any call says why in French, no hang.
const without = async () => {
  const [r, l, c] = await viaRelay([init, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'open', arguments: {} } }], 3);
  assert.equal(r.id, 1);
  assert.equal(r.result.instructions, OFF_MESSAGE);
  assert.deepEqual(l.result.tools.map((t) => t.name), ['jarvis_status']);
  assert.ok(c.result.isError);
  assert.equal(c.result.content[0].text, OFF_MESSAGE);
};
await without();

// 2. Running: only allowlisted tools; looking runs at once, acting asks with the caller's name.
const ran = [], asked = [];
let answer = 'Allow', on = true, free = false;
const tool = (name) => ({ name, description: name, parameters: z.object({ target: z.string().optional() }), execute: async () => { ran.push(name); return 'ok'; } });
const ext = await startExternal({
  tools: [tool('take_screenshot'), tool('act_in_app'), tool('open'), tool('forget_fact'), tool('remember_commitment')],
  dataDir, enabled: () => on, free: () => free, isYes: (a) => a === 'Allow', ask: async (o) => { asked.push(o.placeholder); return answer; },
});
try {
  const call = (id, name, args = {}) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
  const out = await viaRelay([init, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, call(3, 'take_screenshot'), call(4, 'forget_fact')], 4);
  const by = Object.fromEntries(out.map((m) => [m.id, m]));
  assert.deepEqual(by[2].result.tools.map((t) => t.name).sort(), ['act_in_app', 'open', 'take_screenshot']);
  assert.ok(!by[3].result.isError);
  assert.ok(by[4].result.isError, 'non-allowlisted tool refused');
  assert.deepEqual(ran, ['take_screenshot']);
  assert.equal(asked.length, 0);

  answer = 'No';
  const [, no] = await viaRelay([init, call(5, 'act_in_app', { target: 'Notepad' })], 2);
  assert.ok(no.result.isError);
  assert.match(asked[0], /^Claude Code veut agir dans une appli : Notepad/);
  assert.deepEqual(ran, ['take_screenshot']);

  free = true;
  await viaRelay([init, call(6, 'open', { target: 'x' })], 2);
  assert.deepEqual(ran, ['take_screenshot', 'open']);
  assert.equal(asked.length, 1, 'Libre: no extra Allow');

  on = false;
  const [, off] = await viaRelay([init, call(7, 'take_screenshot')], 2);
  assert.ok(off.result.isError);
  assert.equal(off.result.content[0].text, OFF_MESSAGE);

  // Wrong token: dropped before any MCP message is answered.
  const { where } = JSON.parse(fs.readFileSync(path.join(dataDir, 'mcp-external.json'), 'utf8'));
  const closed = await new Promise((resolve) => {
    const s = net.connect(where, () => { s.write('{"jarvisToken":"nope"}\n'); s.write(`${JSON.stringify(init)}\n`); });
    let data = ''; s.on('data', (d) => (data += d)); s.on('error', () => {}); s.on('close', () => resolve(data));
  });
  assert.equal(closed, '');
} finally { ext.close(); }
assert.ok(!fs.existsSync(path.join(dataDir, 'mcp-external.json')), 'discovery file removed on close');
// Closed again: back to the explanation.
await without();

// Jarvis started after the chat: the same connection gets its tools, loses them when it quits, and no call hangs.
{
  const child = spawn(process.execPath, [relay], { env: { ...process.env, JARVIS_DATA_DIR: tmp, JARVIS_MCP_RETRY: '100' }, stdio: ['pipe', 'pipe', 'inherit'] });
  const got = []; let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (c) => { buf += c; for (let i; (i = buf.indexOf('\n')) >= 0;) { got.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const say = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  const until = async (pred, what) => { for (let i = 0; i < 100; i++) { if (got.some(pred)) return got.find(pred); await new Promise((r) => setTimeout(r, 50)); } assert.fail(`${what}: ${JSON.stringify(got)}`); };
  const changes = () => got.filter((m) => m.method === 'notifications/tools/list_changed').length;
  try {
    say(init); await until((m) => m.id === 1, 'initialize');
    let hang = false;
    const slow = { ...tool('read_window'), execute: () => { hang = true; return new Promise(() => {}); } };
    const later = await startExternal({ tools: [tool('open'), slow], dataDir, enabled: () => true, free: () => true, isYes: () => true, ask: async () => 'Allow' });
    await until(() => changes() === 1, 'told that the tools changed');
    say({ id: 10, method: 'tools/list' });
    assert.deepEqual((await until((m) => m.id === 10, 'list')).result.tools.map((t) => t.name).sort(), ['open', 'read_window']);
    assert.ok(!got.some((m) => m.id === 'jarvis-relay-hello'), 'the handover stays between the relay and Jarvis');
    say({ id: 11, method: 'tools/call', params: { name: 'read_window', arguments: {} } });
    for (let i = 0; i < 60 && !hang; i++) await new Promise((r) => setTimeout(r, 50));
    later.close();
    const lost = await until((m) => m.id === 11, 'the call under way is answered');
    assert.ok(lost.error || lost.result?.isError);
    say({ id: 12, method: 'tools/list' });
    assert.deepEqual((await until((m) => m.id === 12, 'list again')).result.tools.map((t) => t.name), ['jarvis_status']);
  } finally { child.stdin.end(); child.kill(); }
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log('external: ok');
