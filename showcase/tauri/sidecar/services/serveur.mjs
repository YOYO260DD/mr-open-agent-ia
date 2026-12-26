// The services MCP server, over stdio (one JSON message per line). No dependency: it runs with Jarvis' own Node.
import { createInterface } from 'node:readline';
import { OUTILS, appelle } from './outils.mjs';

const envoie = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
async function traite(m) {
  if (m.id === undefined || m.id === null) return;
  const ok = (result) => envoie({ id: m.id, result });
  if (m.method === 'initialize') return ok({ protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'jarvis-services', version: '1.0.0' }, instructions: 'Météo, radars et services gratuits. Toujours donner la source et l’heure de lecture.' });
  if (m.method === 'ping') return ok({});
  if (m.method === 'tools/list') return ok({ tools: OUTILS.map(([name, description, inputSchema]) => ({ name, description, inputSchema, annotations: { readOnlyHint: true, openWorldHint: true } })) });
  if (m.method === 'tools/call') {
    try { return ok({ content: [{ type: 'text', text: await appelle(m.params?.name, m.params?.arguments ?? {}) }] }); }
    catch (e) { return ok({ content: [{ type: 'text', text: e.message }], isError: true }); }
  }
  envoie({ id: m.id, error: { code: -32601, message: `Méthode inconnue : ${m.method}` } });
}
createInterface({ input: process.stdin }).on('line', (l) => { if (!l.trim()) return; let m; try { m = JSON.parse(l); } catch { return envoie({ id: null, error: { code: -32700, message: 'Message illisible' } }); } traite(m); });
