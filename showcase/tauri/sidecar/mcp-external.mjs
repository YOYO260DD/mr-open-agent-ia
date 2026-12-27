// The stdio MCP server Claude Code and Codex start (registered as "jarvis"): it relays to the running Jarvis
// (external.mjs). When Jarvis isn't running or the permission is off, it still answers (one status tool, and a clear
// error for anything else) and keeps looking: once Jarvis is there, it hands over and tells the client its tools
// changed, so a chat started before Jarvis gets them without restarting. JARVIS_DATA_DIR moves the data folder, as in
// datadir.mjs.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const OFF = 'Jarvis n’est pas lancé, ou « Laisser Codex et Claude Code utiliser mes outils » est interdit (Jarvis › Général › Autorisations).';
const STATUS = { name: 'jarvis_status', description: 'Says whether the Jarvis app is reachable. Its computer tools appear here by themselves once it is running and allowed.', inputSchema: { type: 'object', properties: {} } };
const file = path.join(process.env.JARVIS_DATA_DIR || os.homedir(), 'Jarvis', 'Data', 'mcp-external.json');
const RETRY = Number(process.env.JARVIS_MCP_RETRY) || 3000;
const HELLO = 'jarvis-relay-hello';

const waiting = new Set(); // ids sent to Jarvis and not answered yet
let hello = null, app = null, trying = false; // hello: the client's initialize params, replayed to Jarvis on handover
const out = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const lines = (stream, each) => {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buf += chunk;
    for (let i; (i = buf.indexOf('\n')) >= 0;) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) each(line); }
  });
};

// Without Jarvis: enough of the protocol for the client to stay connected.
function answer(line) {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m?.id == null || !m.method) return;
  if (m.method === 'initialize') {
    hello = m.params ?? {};
    out({ id: m.id, result: { protocolVersion: hello.protocolVersion ?? '2025-06-18', capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'jarvis', version: '1.0.0' }, instructions: OFF } });
  } else if (m.method === 'ping') out({ id: m.id, result: {} });
  else if (m.method === 'tools/list') out({ id: m.id, result: { tools: [STATUS] } });
  else if (m.method === 'tools/call') out({ id: m.id, result: { content: [{ type: 'text', text: OFF }], isError: true } });
  else out({ id: m.id, error: { code: -32601, message: OFF } });
}

function connect(done) {
  let found = null;
  try { found = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  if (!found?.where || !found?.token) return done(false);
  const s = net.connect(found.where);
  let up = false, heard = false;
  s.on('connect', () => {
    up = true;
    s.write(`${JSON.stringify({ jarvisToken: found.token })}\n`);
    lines(s, (line) => {
      heard = true;
      if (line.includes(HELLO)) { // Jarvis's answer to the replayed initialize: ours, not the client's
        let m; try { m = JSON.parse(line); } catch {}
        if (m?.id === HELLO) { s.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n'); out({ method: 'notifications/tools/list_changed' }); return; }
      }
      try { const m = JSON.parse(line); if (m.id != null && !m.method) waiting.delete(m.id); } catch {}
      process.stdout.write(`${line}\n`);
    });
    if (hello) s.write(`${JSON.stringify({ jsonrpc: '2.0', id: HELLO, method: 'initialize', params: hello })}\n`);
    app = s; done(true);
  });
  s.on('error', () => { if (!up) done(false); });
  s.on('close', () => {
    if (!up || app !== s) return;
    app = null;
    for (const id of waiting) out({ id, error: { code: -32000, message: OFF } }); // never leave a call hanging
    waiting.clear();
    if (hello && heard) out({ method: 'notifications/tools/list_changed' });
  });
}
const look = () => { if (app || trying) return; trying = true; connect(() => { trying = false; }); };

const start = [];
let ready = false;
const take = (line) => {
  if (!app) return answer(line);
  try { const m = JSON.parse(line); if (m.method === 'initialize') hello = m.params ?? {}; if (m.id != null && m.method) waiting.add(m.id); } catch {}
  app.write(`${line}\n`);
};
process.stdout.on('error', () => process.exit(0));
lines(process.stdin, (line) => (ready ? take(line) : start.push(line)));
process.stdin.on('end', () => process.exit(0));
connect(() => { ready = true; for (const line of start.splice(0)) take(line); setInterval(look, RETRY); });
