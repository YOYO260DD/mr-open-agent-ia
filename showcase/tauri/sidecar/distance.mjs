// Jarvis's tools for another AI of the user's, from another computer, over their own Tailscale network. Off by default.
// Three modes: 'lecture' (look only), 'auto' (acting asks for an Allow on this PC each time) and 'total' (acts without
// asking, back to 'lecture' by itself after TOTAL_MS). It listens only on this PC's Tailscale address, never on the
// Wi-Fi or every address, answers only Tailscale peers that send the code, and refuses web pages. The tools are the
// short allowlist of external.mjs, with their own safety checks. MCP over HTTP, one JSON answer per POST /mcp.
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { createToolBridge } from './claudecode.mjs';
import { externalTools } from './external.mjs';

export const MODES = ['off', 'lecture', 'auto', 'total'];
export const MODE_NAMES = { off: 'désactivé', lecture: 'lecture seule', auto: 'avec ton accord', total: 'contrôle total' };
export const PORT = 8929;
export const KEY_NAME = 'remote-key';
export const TOTAL_MS = 2 * 3600e3;
const MAX_BODY = 256 * 1024, MAX_BAD = 8, LOCK_MS = 15 * 60e3, MAX_CALLS = 8;

export const newCode = () => crypto.randomBytes(24).toString('base64url');
/** 100.64.0.0/10, the addresses Tailscale gives out. */
export const isTailnet = (ip) => { const m = /^(?:::ffff:)?100\.(\d+)\.\d+\.\d+$/.exec(String(ip ?? '')); return !!m && net.isIPv4(String(ip).replace('::ffff:', '')) && +m[1] >= 64 && +m[1] < 128; };
/** This PC's Tailscale address or null. Some mobile networks use the same range, so the adapter's name must say so too. */
export function tailnetAddress(nets = os.networkInterfaces(), platform = process.platform) {
  for (const [name, list] of Object.entries(nets)) {
    if (!/tailscale/i.test(name) && !(platform !== 'win32' && /^utun\d|^ts/.test(name))) continue;
    const a = list?.find((x) => (x.family === 'IPv4' || x.family === 4) && isTailnet(x.address));
    if (a) return a.address;
  }
  return null;
}
const same = (a, b) => { const h = (x) => crypto.createHash('sha256').update(String(x)).digest(); return crypto.timingSafeEqual(h(a), h(b)); };

/** Starts listening; mode() is read at every call, so a change or a stop applies at once. → { address, port, close } */
export async function startRemote({ tools, code, mode, ask, isYes, allowActions = () => true, log = () => {}, address = tailnetAddress(), port = PORT, peerOk = isTailnet, now = Date.now }) {
  if (!address) throw new Error('Tailscale n’est pas connecté sur ce PC.');
  if (String(code ?? '').length < 24) throw new Error('code trop court');
  let bad = [], lockedUntil = 0, running = 0;
  const on = () => MODES.includes(mode()) && mode() !== 'off';
  const mayAct = () => on() && mode() !== 'lecture' && allowActions();
  const LOOK = new Set(externalTools(tools, {}).map((t) => t.name).filter((n) => n !== 'act_in_app' && n !== 'open'));
  const list = externalTools(tools, { caller: 'Une IA à distance', enabled: on, free: () => mode() === 'total', ask, isYes }).map((t) => LOOK.has(t.name) ? t : {
    ...t,
    async execute(args, ctx) {
      if (!mayAct()) throw new Error(allowActions() ? 'L’accès à distance est en lecture seule : regarder est permis, agir ne l’est pas.' : 'Les actions sont coupées dans Jarvis (Général › Autorisations).');
      return t.execute(args, ctx);
    },
  });
  const end = (res, status, body, headers = {}) => { if (res.headersSent || res.destroyed) return; res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers }); res.end(body === undefined ? '' : JSON.stringify(body)); };
  const rpcError = (id, c, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code: c, message } });

  const server = http.createServer((req, res) => {
    const peer = req.socket.remoteAddress;
    if (!on() || !peerOk(peer)) return void req.socket.destroy();
    if (req.headers.origin || req.headers['sec-fetch-site']) return end(res, 403, rpcError(null, -32000, 'not for web pages'));
    if (now() < lockedUntil) return end(res, 429, rpcError(null, -32000, 'too many wrong codes, try later'));
    if (!same(req.headers.authorization ?? '', `Bearer ${code}`)) {
      bad = bad.filter((t) => now() - t < LOCK_MS); bad.push(now());
      if (bad.length >= MAX_BAD) { lockedUntil = now() + LOCK_MS; bad = []; log('remote_locked', {}); } else log('remote_refused', {});
      return end(res, 401, rpcError(null, -32000, 'wrong code'));
    }
    if (req.url !== '/mcp') return end(res, 404, rpcError(null, -32000, 'not found'));
    if (req.method !== 'POST') return end(res, 405, undefined, { allow: 'POST' });
    let size = 0; const parts = [];
    req.on('error', () => {});
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { end(res, 413, rpcError(null, -32600, 'too big')); req.destroy(); } else parts.push(c); });
    req.on('end', () => {
      if (size > MAX_BODY) return;
      let m; try { m = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { return end(res, 400, rpcError(null, -32700, 'not JSON')); }
      if (!m || Array.isArray(m) || typeof m !== 'object' || typeof m.method !== 'string') return end(res, 400, rpcError(null, -32600, 'one request per call'));
      if (m.id == null) return end(res, 202);
      if (running >= MAX_CALLS) return end(res, 429, rpcError(m.id, -32000, 'busy'));
      running++;
      const transport = { start: async () => {}, send: async (x) => { end(res, 200, x); } };
      const bridge = createToolBridge({ tools: list, onEvent: (e) => { if (e.type === 'tool_call_start') log('remote_call', { name: e.name, mode: mode() }); } });
      res.on('close', () => { running--; transport.onclose?.(); }); // the other side hung up: stop the tool
      bridge.config.instance.connect(transport).then(() => transport.onmessage(m), (e) => end(res, 500, rpcError(m.id, -32603, e.message)));
    });
  });
  server.headersTimeout = 10_000; server.maxConnections = 32;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, address, resolve); });
  return { address, port: server.address().port, close() { server.close(); server.closeAllConnections(); } };
}

/**
 * Turns it on, off and back to reading by itself. config.remoteMode is saved except 'total', which never survives a
 * restart. status() is what the panel shows.
 */
export function createRemote({ config, saveConfig, secrets, start = startRemote, find = tailnetAddress, changed = () => {}, log = () => {}, later = setTimeout, drop = clearTimeout, every = setInterval, ...rest }) {
  let live = null, error = '', timer = null, total = false, until = 0, chain = Promise.resolve();
  const mode = () => (total ? 'total' : MODES.includes(config.remoteMode) && config.remoteMode !== 'total' ? config.remoteMode : 'off');
  const code = async (fresh) => { let c = fresh ? null : await secrets.get(KEY_NAME); if (!c) { c = newCode(); await secrets.set(KEY_NAME, c); } return c; };
  const sync = (fresh = false) => (chain = chain.then(async () => {
    const at = mode() === 'off' ? null : find();
    if (live && (fresh || live.address !== at)) { live.close(); live = null; }
    if (mode() === 'off') { error = ''; return changed(); }
    if (!at) { error = 'Tailscale n’est pas connecté sur ce PC.'; return changed(); }
    if (!live) try { live = await start({ ...rest, code: await code(fresh), mode, log, address: at }); error = ''; } catch (e) { error = e.code === 'EADDRINUSE' ? 'Le port est déjà pris par un autre programme.' : e.message; log('remote_error', { message: error }); }
    changed();
  }).catch((e) => { error = e.message; log('remote_error', { message: error }); changed(); }));
  // Tailscale can connect after Jarvis, or change address: look again now and then while the access is on.
  every(() => { if (mode() !== 'off' && (live?.address ?? null) !== find()) void sync(); }, 30_000)?.unref?.();
  if (mode() !== 'off') void sync();
  return {
    mode, sync, code: () => code(false), newCode: () => sync(true),
    async set(m) {
      if (!MODES.includes(m)) throw new Error('unknown mode');
      if (timer) { drop(timer); timer = null; }
      total = m === 'total'; until = total ? Date.now() + TOTAL_MS : 0;
      config.remoteMode = total ? 'lecture' : m; saveConfig();
      if (total) { timer = later(() => { total = false; until = 0; timer = null; log('remote_total_over', {}); changed(); }, TOTAL_MS); timer?.unref?.(); }
      await sync();
    },
    status: () => ({ mode: mode(), name: MODE_NAMES[mode()], url: live ? `http://${live.address}:${live.port}/mcp` : '', error, until }),
    close() { live?.close(); live = null; },
  };
}
