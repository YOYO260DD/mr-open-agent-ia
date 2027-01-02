// The speech model downloaded after Live started the voice helper without it (#111): the real sidekick.mjs told it's on
// Windows, with a small model on a local server, a fake Gemini, and a stand-in for the shell that starts and stops the
// helper the way src-tauri/src/voice.rs does. The helper is stopped and started exactly once, after an open call ends.
// Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SIDEKICK = fileURLToPath(new URL('../sidekick.mjs', import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-voicerestart-test-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 }));

// The model's files, held back until the test lets them go.
const body = Buffer.from('a small speech model');
let release = null, held = null;
const hold = () => { held = new Promise((r) => { release = r; }); };
const server = http.createServer(async (req, res) => { await held; res.end(body); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const model = { id: 'test-model', base: `http://127.0.0.1:${server.address().port}/`, files: [{ name: 'a.onnx', size: body.length, sha256: createHash('sha256').update(body).digest('hex') }] };

// Loaded before the sidecar: Windows, the small model instead of the 670 MB one, and a call that needs no Gemini.
const preload = path.join(TMP, 'preload.mjs');
fs.writeFileSync(preload, `import { registerHooks } from 'node:module';
Object.defineProperty(process, 'platform', { value: 'win32' });
const swap = (src, from, to) => { if (!src.includes(from)) throw new Error('not found: ' + from); return src.replace(from, to); };
registerHooks({ load(url, context, next) {
  const r = next(url, context);
  if (url.endsWith('/sidecar/voicemodel.mjs')) return { ...r, source: swap(String(r.source), 'export const MODEL = {', ${JSON.stringify(`export const MODEL = ${JSON.stringify(model)};\nconst REAL_MODEL = {`)}) };
  if (url.endsWith('/sidecar/livebrain.mjs')) return { ...r, source: swap(String(r.source), 'export function createLiveBrain(', 'export const createLiveBrain = () => ({ start: async () => {}, stop() {}, quiet: () => true, pushAudio() {}, pushImage() {}, news() {} });\\nfunction realLiveBrain(') };
  return r;
} });
`);

async function run(name, steps) {
  const home = path.join(TMP, name), data = path.join(home, 'Jarvis', 'Data'), local = path.join(home, 'Local');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ onboarded: true, setupVersion: 99, voice: true, voiceMode: 'live' }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: local, JARVIS_DATA_DIR: home };
  for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_(HANDS|AGENT|OLD_CPU)$/.test(k)) delete env[k];
  const p = spawn(process.execPath, ['--import', pathToFileURL(preload).href, SIDEKICK], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const gone = new Promise((r) => p.once('close', r));
  const send = (m) => p.stdin.write(`${JSON.stringify(m)}\n`);
  // The shell: "on" starts a helper when none runs, and it says ready; "off" stops it. The model counts only at a start.
  const has = () => fs.existsSync(path.join(local, 'Jarvis', 'models', model.id, 'ready.json'));
  const shell = { log: [], helper: null, live: null, calls: [], model: null };
  let buf = '', err = '';
  p.stderr.on('data', (d) => { err += d; });
  p.stdout.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
      let m; try { m = JSON.parse(buf.slice(0, i)); } catch { continue; }
      if (m.type === 'voice_config' && !m.enabled && shell.helper) { shell.helper = null; shell.log.push('stop'); }
      if (m.type === 'voice_config' && m.enabled) {
        shell.live = m.live;
        if (!shell.helper) { shell.helper = { model: has() }; shell.log.push(has() ? 'start with model' : 'start without'); send({ type: 'voice_ready' }); }
      }
      if (m.msg?.kind === 'live') shell.calls.push(m.msg.state);
      if (m.type === 'panel' && m.msg?.kind === 'state') shell.model = m.msg.state.voice;
    }
  });
  const until = async (fn, what) => {
    for (let i = 0; i < 600; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 25)); }
    assert.fail(`${name}: timed out waiting for ${what}\n${JSON.stringify(shell)}\n${err.slice(-2000)}`);
  };
  // Everything sent so far has been answered, and nothing more came of it.
  const settle = async () => { shell.model = null; send({ type: 'panel_open' }); await until(() => shell.model, 'the panel state'); await new Promise((r) => setTimeout(r, 300)); };
  try {
    await until(() => shell.helper, 'the helper');
    await settle();
    assert.deepEqual(shell.log, ['start without'], 'Live starts it with no model');
    await steps({ shell, send, until, settle, has });
  } finally { p.stdin.end(); await Promise.race([gone, new Promise((r) => setTimeout(r, 5000))]); p.kill(); await gone; }
  return shell;
}
const RESTARTED = ['start without', 'stop', 'start with model'];

await run('no-call', async ({ shell, send, until, settle }) => {
  held = null;
  send({ type: 'menu', id: 'voicedl' });
  await until(() => shell.log.length >= 3, 'the restart');
  await settle();
  assert.deepEqual(shell.log, RESTARTED, 'off and on exactly once');
  // Classic, the wake word and any other setting after it use the same helper, which has the model.
  send({ type: 'menu', id: 'voicemode_classic' });
  await until(() => shell.live === false, 'Classic');
  send({ type: 'menu', id: 'wakeword' });
  await settle();
  assert.deepEqual(shell.log, RESTARTED, 'and not again');
});

for (const [name, end] of [['hang-up', { type: 'live_hangup' }], ['switch', { type: 'menu', id: 'voicemode_classic' }], ['sleep', { type: 'system_sleep' }]]) {
  await run(name, async ({ shell, send, until, settle, has }) => {
    hold();
    send({ type: 'menu', id: 'voicedl' });
    send({ type: 'live_toggle' });
    await until(() => shell.calls.at(-1) === 'connecting', 'the call');
    await settle();
    release();
    await until(has, 'the download');
    await settle();
    assert.deepEqual(shell.log, ['start without'], 'the call keeps its helper');
    send(end);
    await until(() => shell.log.length >= 3, 'the restart');
    await settle();
    assert.equal(shell.calls.at(-1), 'closed');
    assert.deepEqual(shell.log, RESTARTED, 'once, when the call is over');
    assert.equal(shell.live, name !== 'switch');
  });
}

{ // Quitting mid-call doesn't start a helper on the way out.
  const shell = await run('quit', async ({ shell, send, until, settle, has }) => {
    held = null;
    send({ type: 'live_toggle' });
    await until(() => shell.calls.at(-1) === 'connecting', 'the call');
    send({ type: 'menu', id: 'voicedl' });
    await until(has, 'the download');
    await settle();
  });
  assert.deepEqual(shell.log, ['start without']);
}

server.close();
console.log('voice restart tests: passed');
