// Reads one service of the catalogue: https only, fixed addresses (an argument can never change the host), a time
// limit, a size limit, and a short cache so a question asked twice doesn't hit a free service twice.
import { SERVICES } from './catalogue.mjs';

const UA = 'JarvisServices/1.0', MAX = 6_000_000, cache = new Map();
export const CACHE_MS = 60_000;
export const need = (id) => { const s = SERVICES[id]; if (!s) throw new Error(`Aucun service « ${id} ». Utilise chercher_service pour voir les noms.`); return s; };

export function adresse(id, args = {}) {
  const [, , , url, params = {}] = need(id);
  return url.replace(/\{(\w+)\}/g, (_, k) => {
    const v = args[k];
    if (v === undefined || v === null || String(v).trim() === '') throw new Error(`Il manque « ${k} » (${params[k]?.[0] || k}, par exemple ${params[k]?.[1]}).`);
    const t = String(v).trim();
    if (t.length > 200) throw new Error(`« ${k} » est trop long.`);
    if (/^\.+$/.test(t)) throw new Error(`« ${k} » n’est pas valable.`);
    // A quote would close the filter some of the public catalogues take.
    return encodeURIComponent(t.replace(/["\\]/g, ' ')).replace(/'/g, '%27');
  });
}

export async function telecharge(url, { ms = 12_000, body, fetch: f = fetch } = {}) {
  const key = url + (body ?? ''), hit = cache.get(key);
  if (hit && Date.now() - hit.t < CACHE_MS) return hit;
  const host = new URL(url).hostname;
  let r;
  try { r = await f(url, { method: body ? 'POST' : 'GET', body, headers: { 'user-agent': UA, accept: 'application/json, */*;q=0.5', ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) }, signal: AbortSignal.timeout(ms) }); }
  catch (e) { throw new Error(`${host} ne répond pas (${e.name === 'TimeoutError' ? 'trop long' : 'connexion impossible'}).`); }
  if (!r.ok) throw new Error(r.status === 429 ? `${host} limite le nombre de demandes ; réessaie dans une minute.` : r.status === 404 ? `${host} n’a rien trouvé pour cette demande.` : `${host} a répondu avec une erreur ${r.status}.`);
  const txt = await r.text();
  if (txt.length > MAX) throw new Error(`La réponse de ${host} est trop grosse.`);
  let data; try { data = JSON.parse(txt); } catch { data = txt; }
  if (typeof data === 'string' && /^\s*<!doctype html|^\s*<html/i.test(data)) throw new Error(`${host} a renvoyé une page web au lieu de données.`);
  const out = { data, t: Date.now() };
  cache.set(key, out); if (cache.size > 80) cache.delete(cache.keys().next().value);
  return out;
}

const garde = (d, chemin) => (chemin ? chemin.split('.').reduce((o, k) => o?.[k], d) : d);

/** Makes an answer short enough to read: long lists and texts cut (and said so), empty values dropped. */
export function allege(v, n = 12, prof = 0) {
  if (typeof v === 'string') return v.length > 600 ? `${v.slice(0, 600)}…` : v;
  if (Array.isArray(v)) { const l = v.slice(0, prof ? Math.max(n, 24) : n).map((x) => allege(x, n, prof + 1)); if (v.length > l.length) l.push(`… ${v.length - l.length} de plus`); return l; }
  if (v && typeof v === 'object') { if (prof > 6) return '…'; return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== '' && !(Array.isArray(x) && !x.length)).slice(0, 60).map(([k, x]) => [k, allege(x, n, prof + 1)])); }
  return v;
}

export async function situe(lieu, opt) {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(lieu);
  if (m) return { nom: `${m[1]}, ${m[2]}`, lat: +m[1], lon: +m[2] };
  const r = (await telecharge(adresse('lieu', { q: lieu }), opt)).data.results?.[0];
  if (!r) throw new Error(`Je ne trouve pas « ${lieu} ».`);
  return { nom: [r.name, r.admin1, r.country].filter(Boolean).join(', '), lat: r.latitude, lon: r.longitude };
}

export async function lire(id, args = {}, opt) {
  const [, , source, , params = {}, chemin] = need(id);
  let ou = null; const a = { ...args };
  if (a.lieu && params.lat && params.lon && a.lat === undefined) { ou = await situe(String(a.lieu), opt); a.lat = ou.lat; a.lon = ou.lon; }
  const { data, t } = await telecharge(adresse(id, a), opt), d = garde(data, chemin);
  return { source, lu_a: new Date(t).toISOString(), ...(ou ? { lieu: ou.nom } : {}), donnees: d === undefined || d === null || (Array.isArray(d) && !d.length) ? 'Aucun résultat.' : d };
}
