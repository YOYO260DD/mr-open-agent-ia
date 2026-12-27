// The app going away (its end of the pipe closed) ends the agent quietly: no crash, nothing written to the log as one.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SIDEKICK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sidekick.mjs');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-pipe-'));
try {
  const env = { ...process.env, HOME: home, USERPROFILE: home, JARVIS_DATA_DIR: path.join(home, 'data') };
  for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_HANDS$|^JARVIS_AGENT$/.test(k)) delete env[k];
  const child = spawn(process.execPath, [SIDEKICK], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  await new Promise((res, rej) => { child.stdout.once('data', res); child.once('exit', () => rej(new Error(`ended early\n${err}`))); });
  const ended = new Promise((r) => child.once('exit', r));
  child.stdout.destroy();
  child.stdin.on('error', () => {});
  const poke = setInterval(() => child.stdin.write('{"type":"ob_hello"}\n'), 100);
  const late = setTimeout(() => child.kill(), 15_000);
  const code = await ended;
  clearInterval(poke); clearTimeout(late);
  assert.equal(code, 0, `it leaves by itself (${code})\n${err.slice(-800)}`);
  assert.doesNotMatch(err, /uncaught exception/);
} finally { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }); }
console.log('closed pipe tests: passed');
