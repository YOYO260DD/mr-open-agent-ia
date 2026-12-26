// Calls every service with its example and says which ones answer with real data: node services/verifie.mjs [category]
import { SERVICES } from './catalogue.mjs';
import { lire } from './lecture.mjs';

export async function verifie(ids = Object.keys(SERVICES), { parallele = 8, ...opt } = {}) {
  const out = [], file = [...ids];
  await Promise.all(Array.from({ length: parallele }, async () => {
    for (let id; (id = file.shift());) {
      const ex = Object.fromEntries(Object.entries(SERVICES[id][4] ?? {}).map(([k, v]) => [k, v[1]])), t = Date.now();
      try { const r = await lire(id, ex, opt); out.push({ id, ok: r.donnees !== 'Aucun résultat.' || !!SERVICES[id][6], ms: Date.now() - t, note: JSON.stringify(r.donnees).slice(0, 130) }); }
      catch (e) { out.push({ id, ok: false, ms: Date.now() - t, note: e.message }); }
    }
  }));
  return out.sort((a, b) => a.ok - b.ok || a.id.localeCompare(b.id));
}
if (process.argv[1]?.endsWith('verifie.mjs')) {
  const cat = process.argv[2], r = await verifie(Object.keys(SERVICES).filter((k) => !cat || SERVICES[k][0] === cat));
  for (const x of r) console.log(`${x.ok ? 'ok ' : 'NON'} ${x.id.padEnd(26)} ${String(x.ms).padStart(5)} ms  ${x.note}`);
  console.log(`${r.filter((x) => x.ok).length} sur ${r.length} répondent.`);
}
