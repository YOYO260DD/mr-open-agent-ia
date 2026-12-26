// Asks every app's address to start an MCP session, with no account: node services/verifie-applis.mjs
// "ouvert" answers without an account, "compte" asks for a sign-in; anything else isn't kept.
import { APPLIS } from './applis.mjs';
const BODY = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'jarvis-services', version: '1.0' } } });
export async function essaie(url) {
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: BODY, signal: AbortSignal.timeout(12_000) });
    if (r.status === 401) { r.body?.cancel(); return ['compte', r.headers.has('www-authenticate') ? 'connexion par navigateur' : '401']; }
    let t = ''; const d = new TextDecoder(); if (r.body) for await (const c of r.body) { t += d.decode(c, { stream: true }); if (t.length > 3000 || t.includes('serverInfo')) break; }
    if (r.ok && /serverInfo|protocolVersion/.test(t)) return ['ouvert', ''];
    return ['non', `${r.status} ${t.slice(0, 90).replace(/\s+/g, ' ')}`];
  } catch (e) { return ['non', String(e.cause?.code ?? e.name)]; }
}
if (process.argv[1]?.endsWith('verifie-applis.mjs')) {
  const file = [...APPLIS], out = [];
  await Promise.all(Array.from({ length: 12 }, async () => { for (let a; (a = file.shift());) out.push([a[0], ...(await essaie(a[2]))]); }));
  out.sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]));
  for (const o of out.filter((x) => x[1] === 'non')) console.log(o.join(' | '));
  for (const k of ['ouvert', 'compte']) console.log(`${k} (${out.filter((x) => x[1] === k).length}) : ${out.filter((x) => x[1] === k).map((x) => x[0] + (x[2] === '401' ? '*' : '')).join(', ')}`);
}
