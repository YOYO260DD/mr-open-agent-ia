// Live where it can't run (#74): the real sidekick.mjs told it's on Linux, with Live saved. It talks in Classic, says so,
// doesn't offer or accept Live, and leaves the saved pick alone. Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canLive } from '../platform.mjs';

const SIDEKICK = fileURLToPath(new URL('../sidekick.mjs', import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-live-'));
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));
const data = path.join(home, 'data'), file = path.join(data, 'Jarvis', 'Data', 'settings.json');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify({ voiceMode: 'live', onboarded: true, setupVersion: 99, voice: true }));

const env = { ...process.env, HOME: home, USERPROFILE: home, JARVIS_DATA_DIR: data };
for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_HANDS$|^JARVIS_AGENT$/.test(k)) delete env[k];
// On a computer that can run Live, the sidecar is told it's another one.
const pretend = canLive(process.platform) ? ['--import', 'data:text/javascript,Object.defineProperty(process,"platform",{value:"linux"})'] : [];
const child = spawn(process.execPath, [...pretend, SIDEKICK], { env, stdio: ['pipe', 'pipe', 'pipe'] });
const out = [];
let buf = '', err = '';
child.stderr.on('data', (d) => { err += d; });
child.stdout.on('data', (d) => {
  buf += d;
  for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) try { out.push(JSON.parse(buf.slice(0, i))); } catch {}
});
const send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
async function next(pred, what, from = 0) {
  for (let i = 0; i < 300; i++) { const m = out.slice(from).find(pred); if (m) return m; await new Promise((r) => setTimeout(r, 50)); }
  assert.fail(`timed out waiting for ${what}\n${err.slice(-2000)}`);
}
try {
  await next((m) => m.type === 'menu', 'start');
  let from = out.length;
  send({ type: 'voice_ready' });
  assert.equal((await next((m) => m.type === 'voice_config', 'voice_config', from)).live, false, 'the helper is in Classic');

  from = out.length;
  send({ type: 'panel_open' });
  const { state } = (await next((m) => m.type === 'panel' && m.msg?.kind === 'state', 'panel state', from)).msg;
  assert.deepEqual([state.voiceMode, state.liveOk, state.liveSaved], ['classic', false, true], 'the panel shows Classic, and knows Live was picked');

  // A pick that gets here anyway is refused out loud, not taken and ignored.
  from = out.length;
  send({ type: 'menu', id: 'voicemode_live' });
  await next((m) => /Live ne marche que sur Mac et Windows/.test(m.msg?.text ?? ''), 'the refusal', from);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).voiceMode, 'live', 'the saved pick is kept for when it can run');

  from = out.length;
  send({ type: 'ob_hello' });
  const ob = (await next((m) => m.type === 'onboard' && m.msg?.kind === 'state', 'setup state', from)).msg;
  assert.deepEqual([ob.voiceMode, ob.liveOk], ['classic', false]);

  const panel = fs.readFileSync(new URL('../../../panel/panel.js', import.meta.url), 'utf8');
  assert.match(panel, /state\.liveSaved \? 'Tu as choisi Live, mais il ne marche que sur Mac et Windows/, 'the Speaking page says so');
} finally { child.stdin.end(); child.kill(); }

{ // While a call is open its voice has the overlay's player: nothing Classic starts, warms up or stops there.
  const side = fs.readFileSync(SIDEKICK, 'utf8');
  assert.match(side, /isLive: \(\) => liveCallOpen\(\),/);
  assert.match(side, /liveCallOpen = \(\) => liveCall\.open;/);
  assert.match(side, /const voice = liveCall\.open \? null : \(VOICE_ON\(\) \? speech\.start\(\) : \(speech\.stop\(\), null\)\);/, 'a typed request');
  for (const f of ['playTour', 'playShowcase']) assert.match(side.slice(side.indexOf(`async function ${f}()`)), /^[^]{0,700}?VOICE_ON\(\) && !liveCall\.open \? speech\.start\(\) : null;/, f);
  assert.match(side, /const v = config\.replies === 'voice' && !liveCall\.open \? speech\.start\(\) : null;/, "the app's own lines");
  assert.match(side, /if \(mode === 'text'\) \{ if \(!liveCall\.open\) speech\.stop\(\);/);
  assert.equal((side.match(/if \(VOICE_ON\(\) && !liveCall\.open\) speech\.prewarm\(\)/g) ?? []).length, 2);
  // A blocked microphone opens this system's own settings page, not always the Mac's.
  assert.match(side, /m\.reason === 'permission' && micSettingsUrl\(process\.platform\)/);
}
console.log('live support tests: passed');
