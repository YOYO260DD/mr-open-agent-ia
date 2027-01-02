// Sign-ins to connections that never hang. gg's client waits for the browser on one fixed port for up to 3 minutes and
// can't be told to stop. Given a saved sign-in that no longer works it waits without ever having opened a page. So its
// login never gets the saved one (mcp.mjs tries that by connecting first, which doesn't wait), and its wait can be ended.
import http from 'node:http';

// Connections whose saved sign-in, or app registration, the service itself said is no longer good.
const deadSignIns = new Set(), deadClients = new Set();
/** Makes gg's OAuth provider start each Sign in clean: without the saved sign-in, and without an app registration that
 *  was turned down. Both stay saved until the new ones are there. */
export function startClean(Provider) {
  const p = Provider?.prototype;
  if (typeof p?.tokens !== 'function' || p.startsClean) return;
  const { tokens, saveTokens, clientInformation, saveClientInformation } = p;
  const signingIn = (it) => !!it.onRedirect; // gg sets it only for a Sign in
  Object.assign(p, {
    startsClean: true,
    // The SDK's words for: the service refused it. (During a Sign in, 'tokens' is about the code from the browser.)
    invalidateCredentials(what) { if (what === 'client') deadClients.add(this.serverName); else if (!signingIn(this)) deadSignIns.add(this.serverName); },
    async tokens(...a) { return signingIn(this) && !this.signedIn ? undefined : tokens.apply(this, a); },
    async saveTokens(...a) { await saveTokens.apply(this, a); this.signedIn = true; deadSignIns.delete(this.serverName); },
    async clientInformation(...a) { return signingIn(this) && !this.clientId && clientRefused(this.serverName) ? undefined : clientInformation.apply(this, a); },
    async saveClientInformation(...a) { await saveClientInformation.apply(this, a); if (signingIn(this)) deadClients.delete(this.serverName); },
  });
}
export const signInRefused = (name) => deadSignIns.has(name), clientRefused = (name) => deadClients.has(name);
/** Both are new, got under another name. */
export const renewed = (name) => { deadSignIns.delete(name); deadClients.delete(name); };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// What the browser would bring back after a no: it ends gg's wait. Sent by http, so nothing else sees it.
const sayNo = (port) => new Promise((r) => { http.get({ host: '127.0.0.1', port, path: '/oauth/callback?error=stopped', agent: false, timeout: 1000 }, (res) => { res.resume(); res.on('close', r); }).on('error', r).on('timeout', function () { this.destroy(); }); });

/** One wait for the browser at a time. port: where gg waits. */
export function createSignIns({ port }) {
  const all = new Map(); // name → its sign-in, from the moment it's asked for: { why, gives, wait }
  // gives: what it got by then still counts (another one only needs the port).
  async function end(s, why, gives = false) {
    if (!s.why || (s.gives && !gives)) Object.assign(s, { why, gives });
    // Only this wait, and only once gg does wait: that's right after it asked for the page. The minute is for a login
    // that fails in a way gg takes for waiting, without ever asking.
    const w = s.wait;
    while (w && !w.over) { if (Date.now() - w.from > (w.asked ? 300 : 60_000)) await sayNo(port); if (!w.over) await sleep(100); }
  }
  return {
    /** Starts one: wait() runs gg's login, done() ends it, why: what stopped it. */
    open(name) {
      const s = { why: null, gives: false, wait: null };
      all.set(name, s);
      return {
        get why() { return s.gives ? null : s.why; },
        done() { if (all.get(name) === s) all.delete(name); },
        /** login(onUrl) is gg's. → its answer, with asked: a page opened. */
        async wait(login, onUrl) {
          const list = [...all.values()];
          for (const b of list.slice(0, Math.max(0, list.indexOf(s)))) await end(b, 'Another sign-in was started.', true); // the ones before it
          if (s.why) return { ok: false, error: s.why, asked: false };
          const w = s.wait = { over: false, asked: false, from: Date.now(), url: null };
          try {
            const r = await login((u) => { Object.assign(w, { asked: true, from: Date.now() }); if (s.why || w.over) return; w.url = u; return onUrl(u); }); // stopped: no page
            const ok = r.ok && (!s.why || s.gives);
            return { ...r, ok, error: ok ? null : s.why ?? r.error, asked: !!w.url };
          } finally { w.over = true; }
        },
      };
    },
    /** The page it's waiting for, once more. */
    again(name, onUrl) { const w = all.get(name)?.wait; if (w?.url && !w.over) onUrl(w.url); },
    /** Ends it, if there is one; why: what its caller is told. */
    stop(name, why) { const s = all.get(name); if (s) end(s, why); },
  };
}
