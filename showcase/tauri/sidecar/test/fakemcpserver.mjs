// A fake MCP server over Streamable HTTP on 127.0.0.1 (plain JSON replies, no SSE): enough of the protocol for gg's
// real MCPClientManager to connect, list tools and call one. Used by cp14-connections.test.mjs. No network beyond loopback.
import http from 'node:http';

export const FAKE_TOOLS = [
  { name: 'search_notes', description: 'Search the notes', inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] }, annotations: { readOnlyHint: true } },
  { name: 'delete_note', description: 'Delete a note', inputSchema: { type: 'object', properties: { id: { type: 'string' } } }, annotations: { destructiveHint: true } },
];

/** lazyAuth: like Google's Gmail server, anyone may connect and list the tools, but a call needs a sign-in. 'no-register':
 *  its sign-in service doesn't let apps register themselves; 'register': it does. origin: the address it says it has.
 *  guard: (tool name, token) → may this call run? (default: none may); all: connecting needs it too. oauth: (form) →
 *  [status, body] of its token address. delay: { ms } before each answer, changed at will.
 *  Starts the server; resolves { url, calls, close }. calls: every JSON-RPC method seen, with its params. */
export function startFakeMcp({ tools = FAKE_TOOLS, token = null, lazyAuth = null, origin = '', guard = () => false, all = false, delay = null, oauth = () => [400, { error: 'invalid_grant' }] } = {}) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    if (delay?.ms) await new Promise((r) => setTimeout(r, delay.ms));
    const reply = (status, o, headers = {}) => res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(o));
    if (lazyAuth && req.url.startsWith('/.well-known/oauth-protected-resource')) return reply(200, { resource: `${origin}/mcp`, authorization_servers: [origin] });
    if (lazyAuth && req.url.startsWith('/.well-known/oauth-authorization-server')) return reply(200, { issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], ...(lazyAuth === 'register' ? { registration_endpoint: `${origin}/register` } : {}) });
    if (lazyAuth && req.url === '/register') { req.on('data', (c) => { reply(201, { ...JSON.parse(String(c)), client_id: 'fake-client' }); }); return; }
    if (lazyAuth && req.url === '/token') { let form = ''; req.on('data', (c) => { form += c; }); req.on('end', () => reply(...oauth(new URLSearchParams(form)))); return; }
    if (req.method !== 'POST') { res.writeHead(req.method === 'DELETE' ? 200 : 405).end(); return; }
    if (token && req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"unauthorized"}'); return; }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const msgs = [].concat(JSON.parse(body));
      if (lazyAuth && msgs.some((m) => (all || m.method === 'tools/call') && !guard(m.params?.name, (req.headers.authorization ?? '').slice(7)))) return reply(401, { error: 'unauthorized' }, { 'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"` });
      const out = [];
      for (const m of msgs) {
        calls.push({ method: m.method, params: m.params ?? null });
        if (m.id === undefined) continue; // a notification
        let result;
        if (m.method === 'initialize') result = { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-notes', version: '1.0.0' } };
        else if (m.method === 'tools/list') result = { tools };
        else if (m.method === 'tools/call') result = { content: [{ type: 'text', text: `found ${JSON.stringify(m.params?.arguments ?? {})} via ${m.params?.name}` }] };
        else if (m.method === 'ping') result = {};
        if (result) out.push({ jsonrpc: '2.0', id: m.id, result });
        else out.push({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `no method ${m.method}` } });
      }
      if (!out.length) { res.writeHead(202).end(); return; }
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'fake-session-1' }).end(JSON.stringify(Array.isArray(JSON.parse(body)) ? out : out[0]));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    resolve({ url: `http://127.0.0.1:${port}/mcp`, calls, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }) });
  }));
}
