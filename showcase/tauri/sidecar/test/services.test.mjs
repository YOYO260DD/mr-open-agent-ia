// The free services server: the catalogue is well formed, an argument can't change the address, the answers are
// read right, and gg's real client can start it and call it. No network: fetch is a fake.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { APPLIS } from '../services/applis.mjs';
import { SERVICES } from '../services/catalogue.mjs';
import { adresse, allege, lire } from '../services/lecture.mjs';
import { OUTILS, appelle, km, opacites } from '../services/outils.mjs';
import { SAFE, checkMcpCall, checkMcpServer, MCP_NAME } from '../safety.mjs';

for (const [id, [cat, donne, source, url, params = {}]] of Object.entries(SERVICES)) {
  assert.ok(cat && donne && source, id);
  assert.equal(new URL(url.replace(/\{\w+\}/g, 'x')).protocol, 'https:', id);
  assert.deepEqual([...new Set([...url.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort(), Object.keys(params).sort(), `${id}: arguments`);
  assert.ok(!new URL(url.replace(/\{\w+\}/g, 'x')).hostname.includes('x.') || !/^https:\/\/[^/]*\{/.test(url), `${id}: fixed host`);
}
assert.ok(Object.keys(SERVICES).length >= 100);
assert.ok(APPLIS.length >= 100);
assert.equal(new Set(APPLIS.map((a) => a[0])).size, APPLIS.length, 'names are unique');
for (const [name, , url] of APPLIS) { assert.match(name, MCP_NAME); assert.equal(checkMcpServer({ name, url }).level, 'ask', name); }

// An argument stays inside its place in the address.
assert.equal(new URL(adresse('wikipedia', { titre: '../../../w/x?a=b#c' })).pathname, '/api/rest_v1/page/summary/..%2F..%2F..%2Fw%2Fx%3Fa%3Db%23c');
assert.ok(!decodeURIComponent(adresse('carburants', { ville: 'X" or 1=1 or "' })).includes('X"'));
assert.throws(() => adresse('wikipedia', { titre: '..' }), /valable/);
assert.throws(() => adresse('wikipedia', {}), /Il manque « titre »/);
assert.throws(() => adresse('rien', {}), /Aucun service/);

const reponses = (table) => async (url) => { const k = Object.keys(table).find((x) => url.includes(x)); if (!k) throw new TypeError('no network'); const v = table[k]; return Buffer.isBuffer(v) ? new Response(v) : new Response(typeof v === 'string' ? v : JSON.stringify(v), { status: v.status ?? 200 }); };
const LIEU = { results: [{ name: 'Test', country: 'France', latitude: 43.3, longitude: 5.4 }] };
const om = (t) => ({ current: { temperature_2m: t, weather_code: 61, apparent_temperature: 9, relative_humidity_2m: 80, precipitation: 1, wind_speed_10m: 10, wind_gusts_10m: 20 }, daily: { time: ['2026-12-27'], weather_code: [0], temperature_2m_min: [1], temperature_2m_max: [9], precipitation_sum: [0], precipitation_probability_max: [5], wind_gusts_10m_max: [30] } });
const mn = { properties: { timeseries: [{ time: new Date(Date.now() - 9 * 3600e3).toISOString(), data: { instant: { details: { air_temperature: -20 } } } }, { time: new Date().toISOString(), data: { instant: { details: { air_temperature: 11 } } } }] } };
const a = JSON.parse(await appelle('meteo', { lieu: 'Test1' }, { fetch: reponses({ geocoding: LIEU, 'api.open-meteo': om(10), 'met.no': mn }) }));
assert.equal(a.maintenant.ciel, 'pluie faible');
assert.deepEqual([a.fiabilite.met_norway, a.fiabilite.ecart], [11, 1], 'the entry closest to now');
assert.match(a.fiabilite.avis, /d’accord/);
// One source down: the other still answers, and it says so.
const b = JSON.parse(await appelle('meteo', { lieu: '10.5, 20.5' }, { fetch: reponses({ 'met.no': mn }) }));
assert.equal(b.maintenant.temperature, 11);
assert.match(b.fiabilite.avis, /Une seule source/);
await assert.rejects(appelle('meteo', { lieu: '1.5, 2.5' }, { fetch: reponses({}) }), /Aucune des deux sources/);
await assert.rejects(appelle('meteo', {}), /Il manque « lieu »/);

// The rain radar's picture: a 4 x 2 RGBA PNG with one wet pixel.
const bloc = (k, d) => { const o = Buffer.alloc(12 + d.length); o.writeUInt32BE(d.length, 0); o.write(k, 4, 'latin1'); d.copy(o, 8); return o; };
const png = (w, h, mouille) => { const e = Buffer.alloc(13); e.writeUInt32BE(w, 0); e.writeUInt32BE(h, 4); e[8] = 8; e[9] = 6; const raw = Buffer.alloc(h * (w * 4 + 1)); for (const [x, y] of mouille) raw[y * (w * 4 + 1) + 1 + x * 4 + 3] = 200; return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), bloc('IHDR', e), bloc('IDAT', deflateSync(raw)), bloc('IEND', Buffer.alloc(0))]); };
assert.deepEqual([...opacites(png(4, 2, [[2, 1]])).a], [0, 0, 0, 0, 0, 0, 200, 0]);
const radar = (m, hors = []) => ({ 'weather-maps': { host: 'https://tilecache.rainviewer.com', radar: { past: [{ time: 1798322000, path: '/v2/radar/x' }] } }, '/v2/coverage': png(256, 256, hors), tilecache: png(256, 256, m), minutely_15: { minutely_15: { time: ['2026-12-27T01:00', '2026-12-27T01:15'], precipitation: [0, 0.4] } } });
const p = JSON.parse(await appelle('radar_pluie', { lieu: '43.3, 5.4' }, { fetch: reponses(radar([[228, 128]])) }));
assert.match(p.radar.pluie, /89 km, côté est/);
assert.match(p.trois_heures.resume, /01:15/);
// Outside every radar's reach it says so, never "no rain"; the forecast still answers.
const sans = JSON.parse(await appelle('radar_pluie', { lieu: '23.1, 5.1' }, { fetch: reponses({ ...radar([], [[128, 128]]), minutely_15: { minutely_15: { time: ['2026-12-27T01:00'], precipitation: [0] } } }) }));
assert.match(sans.radar.erreur, /Aucun radar/);
assert.match(sans.trois_heures.resume, /Pas de pluie/);

const v = JSON.parse(await appelle('radar_avions', { lieu: '43.3, 5.4' }, { fetch: reponses({ adsb: { ac: [{ hex: 'b', lat: 44, lon: 5.4, alt_baro: 10000, gs: 400 }, { hex: 'a', flight: 'AF1 ', lat: 43.4, lon: 5.4, alt_baro: 'ground' }, { hex: 'c' }] } }) }));
assert.deepEqual(v.avions.map((x) => [x.vol, x.cote]), [['AF1', 'nord'], ['b', 'nord']]);
assert.ok(Math.abs(km(48.8566, 2.3522, 43.2965, 5.3698) - 660.5) < 1, "Paris to Marseille");

await assert.rejects(lire('blague', {}, { fetch: async () => new Response('<!DOCTYPE html><html>') }), /page web/);
await assert.rejects(lire('bd_xkcd', {}, { fetch: async () => new Response('x', { status: 429 }) }), /limite/);
assert.deepEqual(allege([1, 2, 3], 2), [1, 2, '… 1 de plus']);
assert.ok(JSON.parse(await appelle('chercher_service', { recherche: 'prix essence carburant' })).services.some((s) => s.service === 'carburants'));
assert.equal(JSON.parse(await appelle('chercher_appli', { recherche: 'notion' })).applis[0].nom, 'notion');
for (const [name] of OUTILS) assert.equal(checkMcpCall({ name, annotations: { readOnlyHint: true } }).level, SAFE, name);

// gg's real client starts the server and calls it.
const { MCPClientManager } = await import('@kenkaiiii/ggcoder/mcp');
const m = new MCPClientManager();
try {
  const [r] = await m.connectAllDetailed([{ name: 'services', command: process.execPath, args: [path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'services', 'serveur.mjs')], enabled: true }]);
  assert.ok(r.ok, r.error);
  assert.equal(r.tools.length, OUTILS.length);
  assert.ok(r.tools.every((t) => t.annotations?.readOnlyHint));
  assert.match(JSON.stringify(await r.tools.find((t) => t.name.endsWith('chercher_appli')).execute({ recherche: 'canva' }, {})), /mcp\.canva\.com/);
} finally { await m.dispose(); }
console.log('services ok');
