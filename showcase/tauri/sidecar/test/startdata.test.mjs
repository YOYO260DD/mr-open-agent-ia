// Only the running app moves old data (#153): importing any sidecar module leaves a home folder with an old Roamies/
// alone, a background agent's process too, and the real sidekick.mjs renames and migrates it once at start, before it
// reads its settings. Every process gets its own temp home. Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SIDECAR = fileURLToPath(new URL('..', import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-startdata-test-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 }));
const settings = JSON.stringify({ onboarded: true, look: 'ultren' });

// A home with both kinds of old data: Roamies/ (no Data/ yet), and the older sidekick/ and sidekick.json in `old`.
function makeHome(name, old = '.gg') {
  const home = path.join(TMP, name);
  fs.mkdirSync(path.join(home, 'Roamies', 'Agents', 'site'), { recursive: true });
  fs.writeFileSync(path.join(home, 'Roamies', 'Agents', 'site', 'index.html'), 'hi');
  fs.mkdirSync(path.join(home, old, 'sidekick'), { recursive: true });
  fs.writeFileSync(path.join(home, old, 'sidekick', 'memory.json'), '{"version":1,"commitments":[],"facts":[]}');
  fs.writeFileSync(path.join(home, old, 'sidekick.json'), settings);
  return home;
}
const tree = (dir) => fs.readdirSync(dir, { recursive: true }).sort().map((f) => {
  const p = path.join(dir, f);
  return fs.statSync(p).isDirectory() ? `${f}/` : `${f}: ${fs.readFileSync(p, 'utf8')}`;
});
function envOf(home, more = {}) {
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_(HANDS|AGENT|DATA_DIR)$/.test(k)) delete env[k];
  return { ...env, ...more };
}
const run = (args, env) => new Promise((resolve) => {
  const p = spawn(process.execPath, args, { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  p.stderr.on('data', (d) => { err += d; });
  p.on('close', (code) => resolve({ code, err }));
});
const importing = (file, env) => run(['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(path.join(SIDECAR, file)).href)}); process.exit(0);`], env);

// Every module but the app's entry point, each imported in its own process.
{
  const files = fs.readdirSync(SIDECAR).filter((f) => f.endsWith('.mjs') && f !== 'sidekick.mjs');
  assert.ok(files.includes('datadir.mjs') && files.includes('store.mjs') && files.includes('agentrun.mjs'));
  const todo = [...files], moved = [];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let f; (f = todo.shift());) {
      const home = makeHome(`import-${f}`), before = tree(home);
      const r = await importing(f, envOf(home));
      assert.equal(r.code, 0, `${f} imports: ${r.err}`);
      if (JSON.stringify(tree(home)) !== JSON.stringify(before)) moved.push(f);
    }
  }));
  assert.deepEqual(moved.sort(), [], 'importing these changed the home folder');
}

// A background agent's process (agents.mjs sets JARVIS_AGENT) leaves it alone too.
{
  const home = makeHome('agent'), before = tree(home);
  const r = await importing('agentrun.mjs', envOf(home, { JARVIS_AGENT: 'a1' }));
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(tree(home), before);
}

// Modules imported before the start follow the data to its new place: nothing is written to the old one afterwards.
{
  const home = makeHome('follow', '.');
  process.env.JARVIS_DATA_DIR = home;
  const D = await import('../datadir.mjs'), store = await import('../store.mjs'), skills = await import('../skills.mjs'), jobs = await import('../jobs.mjs');
  assert.equal(store.DIR, path.join(home, 'sidekick'), 'read in place before the start');
  assert.equal(skills.SKILLS_DIR, path.join(home, 'Roamies', 'Skills'));
  D.startData();
  const data = path.join(home, 'Jarvis', 'Data');
  assert.deepEqual([D.JARVIS_DIR, D.DATA_DIR, D.CONFIG_PATH, store.DIR, store.jarvisRoot(), skills.SKILLS_DIR],
    [path.join(home, 'Jarvis'), data, path.join(data, 'settings.json'), data, path.join(home, 'Jarvis'), path.join(home, 'Jarvis', 'Skills')]);
  const old = tree(path.join(home, 'sidekick'));
  await store.addFact('likes tea');
  await store.saveSession({ ...store.newSession('p', 'm'), messages: [{ role: 'user', content: 'hi' }] });
  await jobs.addJob({ title: 'News', brief: 'Sum up the tech news', due: 'in 2 days' });
  await store.flushWrites();
  assert.match(fs.readFileSync(path.join(data, 'memory.json'), 'utf8'), /likes tea/);
  assert.equal(fs.readdirSync(path.join(data, 'sessions')).length, 1);
  assert.match(fs.readFileSync(path.join(data, 'jobs.json'), 'utf8'), /tech news/);
  assert.deepEqual(tree(path.join(home, 'sidekick')), old, 'the old copy stays as it was');
  assert.ok(!fs.existsSync(path.join(home, 'Roamies')));
  delete process.env.JARVIS_DATA_DIR;
}

// The app's own start, twice: the real sidekick.mjs moves everything the first time, reads the moved settings, and has
// nothing left to move the second time. JARVIS_DATA_DIR keeps its keys out of the real keychain.
{
  const home = makeHome('app', '.');
  const start = () => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(SIDECAR, 'sidekick.mjs')], { env: envOf(home, { JARVIS_DATA_DIR: home }), stdio: ['pipe', 'pipe', 'pipe'] });
    let err = '', buf = '', state = null;
    const timer = setTimeout(() => { p.kill(); reject(new Error(`no panel state\nstderr:\n${err.slice(-2000)}`)); }, 30_000);
    p.stderr.on('data', (d) => { err += d; });
    p.stdout.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        let m; try { m = JSON.parse(buf.slice(0, i)); } catch { continue; }
        if (!state && m.type === 'panel' && m.msg?.kind === 'state') { state = m.msg; p.stdin.end(); p.kill(); }
      }
    });
    p.on('close', () => { clearTimeout(timer); if (state) resolve({ state, err }); else reject(new Error(`stopped early\n${err.slice(-2000)}`)); });
    p.stdin.write('{"type":"panel_open"}\n');
  });
  const first = await start();
  assert.equal(first.err.match(/\[datadir\] moved .*Roamies to /g)?.length, 1, first.err);
  assert.equal(first.err.match(/\[datadir\] moved data to /g)?.length, 1, first.err);
  assert.match(JSON.stringify(first.state), /"look":"ultren"/, 'it runs on the moved settings');
  assert.ok(!fs.existsSync(path.join(home, 'Roamies')), 'renamed');
  assert.equal(fs.readFileSync(path.join(home, 'Jarvis', 'Agents', 'site', 'index.html'), 'utf8'), 'hi');
  assert.match(fs.readFileSync(path.join(home, 'Jarvis', 'Data', 'settings.json'), 'utf8'), /"look":\s*"ultren"/);
  assert.equal(fs.readFileSync(path.join(home, 'sidekick.json'), 'utf8'), settings, 'the old settings are only read');
  const second = await start();
  assert.doesNotMatch(second.err, /\[datadir\] moved/, 'once');
  assert.ok(!fs.existsSync(path.join(home, 'Roamies')));
}
console.log('startdata tests: passed');
