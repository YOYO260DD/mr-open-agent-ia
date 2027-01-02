// What the Speaking page says about a failing voice, through the real sidekick.mjs: a fake VoiceStudio on this computer,
// and Gemini with its answers faked in the sidecar. Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SIDEKICK = fileURLToPath(new URL('../sidekick.mjs', import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-trouble-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

async function sidekick(name, config, { stub = null, keys = null, env: more = {} } = {}) {
  const home = path.join(TMP, name), data = path.join(home, 'data'), dir = path.join(data, 'Jarvis', 'Data');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ onboarded: true, setupVersion: 99, voice: false, replies: 'voice', ...config }));
  if (keys) fs.writeFileSync(path.join(dir, 'test-secrets.json'), JSON.stringify(keys));
  const env = { ...process.env, HOME: home, USERPROFILE: home, JARVIS_DATA_DIR: data, ...more };
  for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_HANDS$|^JARVIS_AGENT$/.test(k)) delete env[k];
  const child = spawn(process.execPath, [...(stub ? ['--import', `data:text/javascript,${encodeURIComponent(stub)}`] : []), SIDEKICK], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const out = [];
  let buf = '', err = '';
  child.stderr.on('data', (d) => { err += d; });
  child.stdout.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) try { out.push(JSON.parse(buf.slice(0, i))); } catch {}
  });
  const next = async (pred, what, from = 0) => {
    for (let i = 0; i < 300; i++) { const m = out.slice(from).find(pred); if (m) return m; await new Promise((r) => setTimeout(r, 50)); }
    assert.fail(`timed out waiting for ${what}\n${JSON.stringify(out.filter((m) => m.type === 'panel').at(-1)?.msg?.state?.voiceProblem)}\n${err.slice(-2000)}`);
  };
  await next((m) => m.type === 'menu', 'start');
  return {
    // Sends m, then waits for a panel state that fits.
    async state(m, fits, what) { const from = out.length; child.stdin.write(`${JSON.stringify(m)}\n`); return (await next((x) => x.type === 'panel' && x.msg?.kind === 'state' && fits(x.msg.state), what, from)).msg.state; },
    async stop() { const gone = new Promise((r) => child.once('close', r)); child.stdin.end(); child.kill(); await gone; },
  };
}
const menu = (id) => ({ type: 'menu', id });

{ // VoiceStudio
  let release, fail = 'error';
  const slow = new Promise((r) => { release = r; });
  const server = http.createServer(async (req, res) => {
    const json = (o) => res.writeHead(200, { 'Content-Type': 'application/json', 'x-omnivoice-backend': '1' }).end(JSON.stringify(o));
    if (req.url === '/health') return json({ status: 'ok' });
    if (req.url === '/engines/tts') { await slow; return json({ active: 'x', backends: [{ id: 'x', available: true }] }); }
    if (req.url === '/v1/audio/voices') return json({ voices: [{ voice_id: 'ben', name: 'Ben', type: 'profile' }] });
    res.writeHead(404).end();
  });
  // Its speech socket: every sentence fails, or (fail = 'starting') it refuses the way it does while starting up.
  server.on('upgrade', (req, socket) => {
    socket.on('error', () => {});
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`);
    if (fail === 'starting') { socket.end(Buffer.from([0x88, 2, 1008 >> 8, 1008 & 255])); return; }
    socket.once('data', () => { const b = Buffer.from('{"type":"error","detail":"out of memory"}'); socket.write(Buffer.concat([Buffer.from([0x81, b.length]), b])); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const s = await sidekick('studio', { tts: 'voicestudio' }, { env: { JARVIS_VOICESTUDIO_URL: `http://127.0.0.1:${server.address().port}` } });
  try {
    const first = await s.state({ type: 'panel_open' }, () => true, 'the panel while VoiceStudio is still answering');
    assert.equal(first.studio.checking, true, 'drawn before the check is done');
    release();
    await s.state({ type: 'panel_open' }, (x) => x.studio?.ok, 'VoiceStudio ready');
    // A reply that failed stays on the page when the next check finds VoiceStudio itself fine.
    await s.state(menu('studiovoice:ben'), (x) => /out of memory/.test(x.voiceProblem), 'the failed reply');
    assert.match((await s.state({ type: 'panel_open' }, (x) => x.studio?.ok, 'checked again')).voiceProblem, /out of memory/);
    // What the check can see for itself is over once the check is fine.
    fail = 'starting';
    await s.state(menu('studiovoice:default'), (x) => /starting up/.test(x.voiceProblem), 'still starting');
    assert.equal((await s.state(menu('voicestudio_check'), (x) => x.studio?.ok, 'started')).voiceProblem, null);
  } finally { await s.stop(); server.closeAllConnections(); server.close(); }
}

// Gemini: its own key fails; without it the Model page's key speaks, so the old key's trouble is gone. On macOS only: the
// key is put in the plain test store, and Linux and Windows always use the system's own.
if (process.platform === 'darwin') {
  const stub = `globalThis.fetch = async (u, i = {}) => { const s = String(u?.url ?? u), bad = new Headers(i.headers).get('x-goog-api-key') === 'own-key-bad-123';
    if (!s.includes('generativelanguage.googleapis.com')) throw new TypeError('fetch failed');
    return bad ? new Response('{"error":{"message":"API key not valid."}}', { status: 400 }) : new Response('{"models":[]}', { status: 200 }); };`;
  const s = await sidekick('gemini', { tts: 'gemini', geminiKeySaved: true }, { stub, keys: { 'gemini-tts': 'own-key-bad-123' } });
  try {
    await s.state({ type: 'panel_open' }, (x) => x.geminiKey, 'its key loaded');
    await s.state({ type: 'panel_key', provider: 'gemini', key: 'shared-key-good-1' }, () => true, 'a key on the Model page');
    await s.state(menu('geminivoice:Puck'), (x) => /clé .* ne marche pas/.test(x.voiceProblem), 'the failed reply');
    assert.equal((await s.state(menu('geminikey_remove'), (x) => x.geminiShared, "the Model page's key in use")).voiceProblem, null);
  } finally { await s.stop(); }
}
console.log('voice trouble tests: passed');
