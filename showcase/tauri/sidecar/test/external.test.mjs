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

// 1. Jarvis not running (no discovery file): a clear French error, no hang.
{
  const [r] = await viaRelay([init], 1);
  assert.equal(r.id, 1);
  assert.equal(r.error.message, OFF_MESSAGE);
}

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
// Closed again: the relay falls back to the error.
const [r] = await viaRelay([init], 1);
assert.equal(r.error.message, OFF_MESSAGE);
fs.rmSync(tmp, { recursive: true, force: true });
console.log('external: ok');
