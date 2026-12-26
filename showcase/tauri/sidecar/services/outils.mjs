// The tools the services server gives Jarvis. All of them only read public data.
import { inflateSync } from 'node:zlib';
import { APPLIS } from './applis.mjs';
import { SERVICES } from './catalogue.mjs';
import { adresse, allege, lire, situe, telecharge } from './lecture.mjs';
import { verifie } from './verifie.mjs';

const rad = Math.PI / 180, r1 = (x) => Math.round(x * 10) / 10;
export const km = (a, b, c, d) => { const u = Math.sin((c - a) * rad / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin((d - b) * rad / 2) ** 2; return 12742 * Math.asin(Math.sqrt(u)); };
export const cote = (a, b, c, d) => { const y = Math.sin((d - b) * rad) * Math.cos(c * rad), x = Math.cos(a * rad) * Math.sin(c * rad) - Math.sin(a * rad) * Math.cos(c * rad) * Math.cos((d - b) * rad); return ['nord', 'nord-est', 'est', 'sud-est', 'sud', 'sud-ouest', 'ouest', 'nord-ouest'][Math.round(((Math.atan2(y, x) / rad + 360) % 360) / 45) % 8]; };
const TEMPS = { 0: 'ciel dégagé', 1: 'plutôt dégagé', 2: 'partiellement nuageux', 3: 'couvert', 45: 'brouillard', 48: 'brouillard givrant', 51: 'bruine légère', 53: 'bruine', 55: 'forte bruine', 56: 'bruine verglaçante', 57: 'bruine verglaçante', 61: 'pluie faible', 63: 'pluie', 65: 'forte pluie', 66: 'pluie verglaçante', 67: 'forte pluie verglaçante', 71: 'neige faible', 73: 'neige', 75: 'forte neige', 77: 'neige en grains', 80: 'averses', 81: 'averses soutenues', 82: 'violentes averses', 85: 'averses de neige', 86: 'fortes averses de neige', 95: 'orage', 96: 'orage avec grêle', 99: 'violent orage avec grêle' };
const essai = (p) => p.then((v) => ({ v }), (e) => ({ e: e.message }));

export async function meteo({ lieu }, opt) {
  const o = await situe(lieu, opt), a = { lat: o.lat, lon: o.lon };
  const [m, n] = await Promise.all([essai(lire('meteo_previsions', a, opt)), essai(lire('meteo_norvege', a, opt))]);
  if (m.e && n.e) throw new Error(`Aucune des deux sources ne répond : ${m.e} ${n.e}`);
  // The Norwegian series is hourly: the entry closest to now, not simply the first one.
  const serie = Array.isArray(n.v?.donnees) ? n.v.donnees : [], d2 = [...serie].sort((x, y) => Math.abs(new Date(x.time) - Date.now()) - Math.abs(new Date(y.time) - Date.now()))[0]?.data.instant.details;
  const c = m.v?.donnees.current, j = m.v?.donnees.daily, t1 = c?.temperature_2m, t2 = d2?.air_temperature, out = { lieu: o.nom, lu_a: new Date().toISOString() };
  if (c) out.maintenant = { ciel: TEMPS[c.weather_code] ?? `code ${c.weather_code}`, temperature: t1, ressenti: c.apparent_temperature, humidite: `${c.relative_humidity_2m} %`, pluie_mm: c.precipitation, vent_kmh: c.wind_speed_10m, rafales_kmh: c.wind_gusts_10m };
  else out.maintenant = { temperature: t2, vent_kmh: r1((d2?.wind_speed ?? 0) * 3.6) };
  if (j) out.jours = j.time.map((x, i) => ({ jour: x, ciel: TEMPS[j.weather_code[i]] ?? '', min: j.temperature_2m_min[i], max: j.temperature_2m_max[i], pluie_mm: j.precipitation_sum[i], risque_pluie: `${j.precipitation_probability_max[i]} %`, rafales_kmh: j.wind_gusts_10m_max[i] }));
  out.fiabilite = t1 !== undefined && t2 !== undefined ? { open_meteo: t1, met_norway: t2, ecart: r1(Math.abs(t1 - t2)), avis: Math.abs(t1 - t2) <= 2 ? 'Les deux sources sont d’accord.' : 'Les deux sources diffèrent : température à prendre avec prudence.' } : { avis: `Une seule source a répondu (${m.e ?? n.e ?? 'réponse incomplète'})` };
  out.sources = 'Open-Meteo et MET Norway';
  return out;
}

/** A PNG's alpha per pixel (8-bit RGBA or palette, not interlaced: what the rain radar sends). */
export function opacites(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('Image du radar illisible.');
  let p = 8, w = 0, h = 0, type = 0, bits = 0, trns = null; const idat = [];
  while (p < buf.length) { const n = buf.readUInt32BE(p), k = buf.toString('latin1', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + n); if (k === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); bits = d[8]; type = d[9]; if (d[12]) throw new Error('Image du radar illisible.'); } else if (k === 'tRNS') trns = d; else if (k === 'IDAT') idat.push(d); p += n + 12; }
  const canaux = { 3: 1, 6: 4 }[type]; if (!canaux || (type === 6 && bits !== 8) || w * h > 4_000_000) throw new Error('Image du radar illisible.');
  const bpp = Math.max(1, canaux * bits >> 3), ligne = Math.ceil(w * canaux * bits / 8), raw = inflateSync(Buffer.concat(idat)), out = new Uint8Array(w * h); let av = new Uint8Array(ligne);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (ligne + 1)], l = Uint8Array.from(raw.subarray(y * (ligne + 1) + 1, (y + 1) * (ligne + 1)));
    for (let i = 0; i < ligne; i++) { const a = i >= bpp ? l[i - bpp] : 0, b = av[i], c = i >= bpp ? av[i - bpp] : 0; let q = 0; if (f === 1) q = a; else if (f === 2) q = b; else if (f === 3) q = (a + b) >> 1; else if (f === 4) { const e = a + b - c, x = Math.abs(e - a), z = Math.abs(e - b), v = Math.abs(e - c); q = x <= z && x <= v ? a : z <= v ? b : c; } l[i] = (l[i] + q) & 255; }
    for (let x = 0; x < w; x++) out[y * w + x] = type === 6 ? l[x * 4 + 3] : (() => { const k = (l[x * bits >> 3] >> (8 - bits - (x * bits) % 8)) & ((1 << bits) - 1); return trns && k < trns.length ? trns[k] : 255; })();
    av = l;
  }
  return { w, h, a: out };
}

export async function radarPluie({ lieu }, opt = {}) {
  const o = await situe(lieu, opt), f = opt.fetch ?? fetch, out = { lieu: o.nom };
  const [prev, img] = await Promise.all([
    essai(telecharge(`https://api.open-meteo.com/v1/forecast?latitude=${o.lat}&longitude=${o.lon}&minutely_15=precipitation&forecast_minutely_15=12&timezone=auto`, opt)),
    essai((async () => {
      const { data } = await telecharge(adresse('radar_pluie_images'), opt), v = data.radar?.past?.at(-1);
      if (!v || new URL(data.host).hostname !== 'tilecache.rainviewer.com') throw new Error('Le radar n’a pas d’image récente.');
      const image = async (chemin) => { const r = await f(`${data.host}${chemin}`, { signal: AbortSignal.timeout(12_000) }); if (!r.ok) throw new Error(`Le radar a répondu avec une erreur ${r.status}.`); return opacites(Buffer.from(await r.arrayBuffer())); };
      // Where no radar looks, the rain picture is empty too: "no rain" would be a guess.
      const [pluie, hors] = await Promise.all([image(`${v.path}/256/7/${o.lat}/${o.lon}/2/1_1.png`), image(`/v2/coverage/0/256/7/${o.lat}/${o.lon}/0/0_0.png`)]);
      if (hors.a[(hors.h >> 1) * hors.w + (hors.w >> 1)]) throw new Error('Aucun radar de pluie ne couvre cet endroit ; seule la prévision est disponible.');
      return { t: v.time, ...pluie };
    })()),
  ]);
  if (img.v) {
    const { w, h, a, t } = img.v, px = 156543.03 * Math.cos(o.lat * rad) / 128 / 1000; let pres = Infinity, ou = '', n = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (a[y * w + x] > 40) { n++; const dx = x - w / 2, dy = y - h / 2, d = Math.hypot(dx, dy) * px; if (d < pres) { pres = d; ou = ['est', 'sud-est', 'sud', 'sud-ouest', 'ouest', 'nord-ouest', 'nord', 'nord-est'][(Math.round(Math.atan2(dy, dx) / rad / 45) + 8) % 8]; } }
    out.radar = { image_de: new Date(t * 1000).toISOString(), rayon_vu_km: Math.round(w / 2 * px), pluie: pres < 2 * px ? 'Il pleut sur place.' : n ? `Pluie la plus proche à ${Math.round(pres)} km, côté ${ou}.` : 'Aucune pluie autour.', zone_couverte: `${r1(n / (w * h) * 100)} %` };
  } else out.radar = { erreur: img.e };
  if (prev.v) { const q = prev.v.data.minutely_15, i = q.precipitation.findIndex((x) => x > 0); out.trois_heures = { resume: i < 0 ? 'Pas de pluie prévue dans les 3 heures.' : `Pluie prévue vers ${q.time[i].slice(11)}.`, total_mm: r1(q.precipitation.reduce((s, x) => s + (x ?? 0), 0)) }; } else out.trois_heures = { erreur: prev.e };
  if (img.e && prev.e) throw new Error(`${img.e} ${prev.e}`);
  out.sources = 'RainViewer (radar) et Open-Meteo (prévision)';
  return out;
}

export async function radarAvions({ lieu, rayon_km: R = 50 }, opt) {
  const o = await situe(lieu, opt), nm = Math.min(250, Math.max(1, Math.round(R / 1.852)));
  const { data, t } = await telecharge(adresse('avions', { lat: o.lat, lon: o.lon, rayon: nm }), opt);
  const l = (data.ac ?? []).filter((x) => x.lat !== undefined && x.lon !== undefined).map((x) => ({ vol: (x.flight ?? '').trim() || x.r || x.hex, type: x.t, immatriculation: x.r, distance_km: Math.round(km(o.lat, o.lon, x.lat, x.lon)), cote: cote(o.lat, o.lon, x.lat, x.lon), altitude_m: x.alt_baro === 'ground' ? 'au sol' : x.alt_baro === undefined ? undefined : Math.round(x.alt_baro * 0.3048), vitesse_kmh: x.gs === undefined ? undefined : Math.round(x.gs * 1.852) })).sort((a, b) => a.distance_km - b.distance_km);
  return { lieu: o.nom, lu_a: new Date(t).toISOString(), total: l.length, avions: l.slice(0, 20), source: 'adsb.lol (certains avions, surtout militaires, n’apparaissent pas)' };
}

export async function radarsRoutiers({ lieu, rayon_km: R = 10 }, opt = {}) {
  const o = await situe(lieu, opt), m = Math.round(Math.min(40, Math.max(1, R)) * 1000), body = `data=${encodeURIComponent(`[out:json][timeout:20];node[highway=speed_camera](around:${m},${o.lat},${o.lon});out 200;`)}`;
  let r = null, err;
  for (const h of ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter']) { try { r = await telecharge(h, { ...opt, body, ms: 25_000 }); break; } catch (e) { err = e; } }
  if (!r) throw err;
  const l = (r.data.elements ?? []).map((x) => ({ distance_km: r1(km(o.lat, o.lon, x.lat, x.lon)), cote: cote(o.lat, o.lon, x.lat, x.lon), limite: x.tags?.maxspeed, position: `${x.lat.toFixed(4)}, ${x.lon.toFixed(4)}` })).sort((a, b) => a.distance_km - b.distance_km);
  return { lieu: o.nom, total: l.length, radars_fixes: l.slice(0, 25), source: 'OpenStreetMap (radars fixes relevés par des bénévoles : la liste peut être incomplète, et les radars mobiles n’y sont pas)' };
}

const plat = (s) => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’'-]/g, ' ');
const cherche = (l, q, txt) => { const w = plat(q).split(/\s+/).filter((x) => x.length > 2); return w.length ? l.map((x) => [w.filter((m) => plat(txt(x)).includes(m.replace(/s$/, ''))).length, x]).filter((x) => x[0]).sort((a, b) => b[0] - a[0]).map((x) => x[1]) : l; };
const CATS = [...new Set(Object.values(SERVICES).map((s) => s[0]))];

export function chercherService({ recherche = '', categorie }) {
  const l = cherche(Object.entries(SERVICES).filter(([, s]) => !categorie || s[0] === categorie), recherche, ([k, s]) => `${k} ${s[0]} ${s[1]} ${s[2]}`);
  return { total: l.length, services: l.slice(0, 40).map(([k, s]) => ({ service: k, donne: s[1], source: s[2], arguments: Object.fromEntries(Object.entries(s[4] ?? {}).map(([p, v]) => [p, `${v[0] ? `${v[0]}, ` : ''}ex. ${v[1]}`])), ...(s[4]?.lat && s[4]?.lon ? { ou_bien: 'lieu : nom de ville' } : {}) })), categories: CATS };
}
export function chercherAppli({ recherche = '' }) {
  const l = cherche(APPLIS, recherche, (a) => `${a[0]} ${a[1]} ${a[3]}`);
  return { total: l.length, applis: l.slice(0, 40).map(([nom, donne, url]) => ({ nom, donne, url })), pour_connecter: 'add_connection avec name = nom et url = url. La connexion au compte se fait dans le navigateur. github et alphavantage demandent une clé.' };
}
export async function etatServices({ categorie }, opt) {
  const r = await verifie(Object.keys(SERVICES).filter((k) => SERVICES[k][0] === categorie), opt);
  return { verifie_a: new Date().toISOString(), repondent: `${r.filter((x) => x.ok).length} sur ${r.length}`, en_panne: r.filter((x) => !x.ok).map((x) => ({ service: x.id, raison: x.note })) };
}

const LIEU = { lieu: { type: 'string', description: 'Ville ou « latitude, longitude »' } };
const O = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const RAYON = (d) => ({ rayon_km: { type: 'number', description: `Rayon en km (${d} par défaut)` } });
export const OUTILS = [
  ['meteo', 'Météo d’un lieu : maintenant et 7 jours, en comparant deux sources indépendantes. À utiliser pour toute question de météo.', O(LIEU, ['lieu']), meteo],
  ['radar_pluie', 'Radar de pluie en direct autour d’un lieu : pleut-il, où est la pluie la plus proche, va-t-il pleuvoir dans les 3 heures.', O(LIEU, ['lieu']), radarPluie],
  ['radar_avions', 'Avions en vol en ce moment autour d’un lieu : vol, type, altitude, vitesse, distance.', O({ ...LIEU, ...RAYON(50) }, ['lieu']), radarAvions],
  ['radars_routiers', 'Radars de vitesse fixes autour d’un lieu et leur limite.', O({ ...LIEU, ...RAYON(10) }, ['lieu']), radarsRoutiers],
  ['chercher_service', `Cherche parmi ${Object.keys(SERVICES).length} services gratuits sans clé (carburants, trains, séismes, adresses, entreprises, devises, crypto, Wikipédia, livres, produits, jeux, sport…). Donne leur nom et leurs arguments pour lire_service.`, O({ recherche: { type: 'string', description: 'Mots en français' }, categorie: { type: 'string', enum: CATS } }), chercherService],
  ['lire_service', 'Lit un service trouvé avec chercher_service. La réponse indique sa source et l’heure de lecture : les citer.', O({ service: { type: 'string' }, arguments: { type: 'object', description: 'Les arguments du service', additionalProperties: true } }, ['service']), ({ service, arguments: a }, opt) => lire(service, a ?? {}, opt)],
  ['etat_services', 'Vérifie en direct quels services d’une catégorie répondent.', O({ categorie: { type: 'string', enum: CATS } }, ['categorie']), etatServices],
  ['chercher_appli', `Annuaire de ${APPLIS.length} applis à connecter (Notion, Slack, GitHub, Canva, Stripe, Todoist…) : donne l’adresse officielle à passer à add_connection.`, O({ recherche: { type: 'string', description: 'Nom ou usage' } }), chercherAppli],
];

export async function appelle(nom, args = {}, opt) {
  const o = OUTILS.find((x) => x[0] === nom); if (!o) throw new Error(`Aucun outil ${nom}.`);
  for (const k of o[2].required) if (args[k] === undefined || args[k] === '') throw new Error(`Il manque « ${k} ».`);
  const r = await o[3](args, opt), long = (n) => JSON.stringify(allege(r, n), null, 1);
  // Fewer rows rather than a cut in the middle of one.
  for (const n of [40, 12, 6, 3]) { const t = long(n); if (t.length <= 14_000) return t; }
  return `${long(3).slice(0, 14_000)}\n… (réponse coupée)`;
}
