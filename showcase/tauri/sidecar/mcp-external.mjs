// The stdio MCP server Claude Code and Codex start (registered as "jarvis"): it relays to the running Jarvis
// (external.mjs). When Jarvis isn't running or the permission is off, it answers every request with a clear error
// instead of hanging. JARVIS_DATA_DIR moves the data folder, as in datadir.mjs.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const OFF = 'Jarvis n’est pas lancé, ou « Laisser Codex et Claude Code utiliser mes outils » est interdit (Jarvis › Général › Autorisations).';
const file = path.join(process.env.JARVIS_DATA_DIR || os.homedir(), 'Jarvis', 'Data', 'mcp-external.json');

function refuse() {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m?.id != null && m.method) process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: OFF } })}\n`);
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

let found = null;
try { found = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
if (!found?.where || !found?.token) refuse();
else {
  const s = net.connect(found.where);
  let up = false;
  s.on('connect', () => { up = true; s.write(`${JSON.stringify({ jarvisToken: found.token })}\n`); process.stdin.pipe(s); s.pipe(process.stdout); });
  s.on('error', () => { if (!up) refuse(); else process.exit(1); });
  s.on('close', () => { if (up) process.exit(0); });
}
