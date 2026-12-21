// Jarvis's computer tools for the user's own Claude Code and Codex (Général › Autorisations: « Laisser Codex et Claude
// Code utiliser mes outils », off by default). They start mcp-external.mjs over stdio; it reads the discovery file
// written here (pipe/socket name + a random token, readable only by this user) and relays to this listener, where
// the same createToolBridge as Jarvis's own agents runs a short allowlist of tools, with their own safety checks.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createToolBridge } from './claudecode.mjs';

// Looking and acting on screen only: no memory, settings, jobs, skills or agents.
export const EXTERNAL_TOOLS = ['take_screenshot', 'list_windows', 'read_window', 'act_in_app', 'open', 'read_file', 'list_files', 'search_files'];
const LOOK_ONLY = new Set(['take_screenshot', 'list_windows', 'read_window', 'read_file', 'list_files', 'search_files']);
const VERB = { act_in_app: 'agir dans une appli', open: 'ouvrir' };
export const DISCOVERY = 'mcp-external.json';
export const OFF_MESSAGE = 'Jarvis n’est pas lancé, ou « Laisser Codex et Claude Code utiliser mes outils » est interdit (Jarvis › Général › Autorisations).';

const callerName = (info) => {
  const n = String(info?.name ?? '');
  return /claude/i.test(n) ? 'Claude Code' : /codex/i.test(n) ? 'Codex' : (n.slice(0, 40) || 'Un agent externe');
};
const what = (name, args) => {
  const t = args?.target ?? args?.app ?? args?.task ?? args?.instruction ?? '';
  return `${VERB[name] ?? name}${t ? ` : ${String(t).slice(0, 80)}` : ''}`;
};

/** The allowlisted tools for one caller. Every call re-checks enabled(); acting ones ask first unless free(). */
export function externalTools(tools, { caller, enabled, free, ask, isYes }) {
  return tools.filter((t) => EXTERNAL_TOOLS.includes(t.name)).map((t) => ({
    ...t,
    async execute(args, ctx) {
      if (!enabled()) throw new Error(OFF_MESSAGE);
      if (!LOOK_ONLY.has(t.name) && !free()) {
        const answer = await ask({ placeholder: `${caller} veut ${what(t.name, args)}`, choices: ['Allow', "Don't allow"] }, ctx?.signal);
        if (!isYes(answer)) throw new Error(`L’utilisateur a refusé : ${caller} n’a pas le droit de ${VERB[t.name] ?? t.name} cette fois.`);
      }
      return t.execute(args, ctx);
    },
  }));
}

/** Starts listening and writes the discovery file; returns { where, close }. */
export async function startExternal({ tools, dataDir, enabled, free, ask, isYes, log = () => {} }) {
  const token = crypto.randomBytes(24).toString('hex');
  let dir = null, where;
  if (process.platform === 'win32') where = `\\\\.\\pipe\\jarvis-mcp-${crypto.randomBytes(12).toString('hex')}`;
  else { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mcp-')); where = path.join(dir, 'mcp.sock'); } // mkdtemp is 0700
  const sockets = new Set();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.setEncoding('utf8');
    sock.on('error', () => {});
    let buf = '', transport = null, caller = 'Un agent externe';
    const timer = setTimeout(() => { if (!transport) sock.destroy(); }, 5000);
    sock.on('close', () => { clearTimeout(timer); sockets.delete(sock); transport?.onclose?.(); });
    sock.on('data', (chunk) => {
      buf += chunk;
      for (let i; (i = buf.indexOf('\n')) >= 0;) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (!transport) {
          // The first line must be the token from the discovery file: only this user can read it.
          const ok = typeof m?.jarvisToken === 'string' && m.jarvisToken.length === token.length && crypto.timingSafeEqual(Buffer.from(m.jarvisToken), Buffer.from(token));
          if (!ok) { log('external_refused', {}); return void sock.destroy(); }
          clearTimeout(timer);
          transport = { send: async (x) => { if (!sock.destroyed) sock.write(`${JSON.stringify(x)}\n`); }, start: async () => {} };
          continue;
        }
        if (m.method === 'initialize') {
          caller = callerName(m.params?.clientInfo);
          const bridge = createToolBridge({ tools: externalTools(tools, { caller, enabled, free, ask, isYes }), onEvent: (e) => { if (e.type === 'tool_call_start') log('external_call', { caller, name: e.name }); } });
          void bridge.config.instance.connect(transport);
        }
        if (!transport.onmessage) { if (m.id != null) void transport.send({ jsonrpc: '2.0', id: m.id, error: { code: -32002, message: 'initialize first' } }); continue; }
        transport.onmessage(m);
      }
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(where, resolve); });
  const file = path.join(dataDir, DISCOVERY);
  fs.writeFileSync(file, JSON.stringify({ where, token, pid: process.pid }), { mode: 0o600 }); // Data/ is in the user's profile
  return {
    where,
    close() {
      for (const s of sockets) s.destroy();
      server.close();
      try { fs.rmSync(file, { force: true }); } catch {}
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
