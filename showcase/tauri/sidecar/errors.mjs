// One place that words every error a person sees. explain() turns whatever went wrong into one short line that says
// what happened and what to do. The raw error never reaches the screen: it goes to the activity log and to Copy
// details. Causes Jarvis doesn't recognise keep their area's code in the line, so a report can be traced.
import { redact } from './diagnostics.mjs';
import { outOfCredit } from './limits.mjs';

/** The longest a line may be. */
export const MAX_LINE = 60;
/** The setup guide shows sign-in and key errors on one row of 430 px, about 7.8 px a character: this many fit, */
export const GUIDE_LINE = 55;
/** and this many with Copy details beside them on the same row. */
export const GUIDE_LINKED = 41;

const NET = /fetch failed|network|ENOTFOUND|EAI_AGAIN|ECONNRE(?:SET|FUSED)|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|UND_ERR|socket hang up|timed? ?out|error sending request|dns error|connection (?:refused|reset|closed)/i;
const DISK_FULL = /ENOSPC|no space left|os error 28|disk full|not enough (?:disk )?space/i;
const NO_ACCESS = /EACCES|EPERM|EROFS|permission denied|operation not permitted|read-only|os error (?:13|30)\b/i;

// Each cause: [code, how to spot it (in the error's summary, or from the error itself), the line, offer Copy details].
// The first match wins. `where: 'model'` on a line means the fix is on the panel's Model page.
const AREAS = {
  'sign-in': {
    guide: true,
    code: 'E10',
    unknown: () => 'La connexion a échoué (E10). Réessaie.',
    known: [
      ['E11', /cancell?ed|AbortError/i, () => 'Connexion annulée.'],
      ['E12', (e, s) => e?.name === 'ChatGPTPlanNotEnabledError' || /plan use isn't enabled|access_denied/i.test(s), () => 'Ton forfait ChatGPT ne va pas ici. Prends une clé API.'],
      ['E13', /invalid_grant/i, (c) => `Connexion à ${c.who} inachevée. Réessaie.`, true],
      ['E14', /invalid_client|different app registration|didn't finish registering/i, (c) => `${c.who} : réglage inachevé. Réessaie.`, true],
      ['E15', /didn't come back from the browser|closed without a callback|No callback URL|Could not complete the sign-in|local sign-in listener/i, (c) => `${c.who} n’a pas répondu dans le navigateur. Réessaie.`],
      ['E16', /different ChatGPT account/i, () => 'C’était un autre compte ChatGPT. Réessaie.'],
      ['E17', /ID token|signing keys|state mismatch|no authorization code|missing tokens/i, (c) => `${c.who} a mal répondu. Réessaie.`, true],
      ['E18', /sign-in didn't finish/i, (c) => `Connexion à ${c.who} inachevée. Réessaie.`],
      ['E19', DISK_FULL, () => 'Disque plein : libère de la place pour te connecter.'],
      ['E1A', NET, (c) => `${c.who} ne répond pas. Vérifie Internet.`],
    ],
  },
  reply: {
    code: 'E20',
    unknown: () => 'Un problème est survenu (E20). Repose ta question.',
    known: [
      ['E21', /Claude Code is updating/i, () => 'Claude Code se met à jour. Réessaie dans une minute.'],
      ['E22', /not logged in|NotLoggedIn|\b401\b|unauthori[sz]ed|invalid_grant|token refresh failed|authentication_error|(?:invalid|incorrect).{0,6}api.?key/i, (c) => `Ma connexion à ${c.who} est coupée. Reconnecte-toi.`, false, 'model'],
      ['E23', (e, s) => outOfCredit(s), () => 'Ce compte n’a plus de crédit. Recharge ou change de modèle.', false, 'model'],
      ['E24', /usage.?limit|quota|rate.?limit|\b429\b|too many requests/i, () => 'La limite de ce modèle est atteinte. Prends-en un autre.', false, 'model'],
      ['E25', /context.{0,20}(?:length|window)|prompt is too long|too many tokens|maximum context|exceeds the available context/i, () => 'La discussion est trop longue. Commences-en une nouvelle.'],
      ['E26', /model_not_found|model.{0,40}(?:not found|does not exist|not available|not supported)/i, () => 'Ce modèle n’est pas disponible. Prends-en un autre.', false, 'model'],
      // A model on this computer (Ollama, LM Studio) that didn't load or ran out of memory (#107). Before E28: Ollama's
      // "timed out waiting for llama runner to start" isn't the internet.
      ['E2A', /failed to load model|error loading model|model (?:is )?unloaded|no models? (?:are )?loaded|llama runner|requires more system memory|out of (?:video |device )?memory|insufficient memory/i, () => 'Le modèle n’a pas chargé. Prends-en un plus petit.', false, 'model'],
      ['E27', /overloaded|\b5(?:0[0234]|29)\b|service unavailable|bad gateway|internal server error/i, (c) => `${c.who} a un problème en ce moment. Réessaie bientôt.`],
      ['E28', NET, (c) => `${c.who} ne répond pas. Vérifie Internet.`],
      // The provider's own filter cut the answer off (Anthropic: "Output blocked by content filtering policy").
      ['E29', /content.?filter|content (?:management )?policy|blocked by .{0,30}(?:filter|policy)/i, (c) => `Le filtre de ${c.who} a bloqué la réponse. Reformule.`],
    ],
  },
  key: {
    guide: true,
    code: 'E30',
    unknown: () => 'Clé non enregistrée (E30). Réessaie.',
    known: [
      ['E31', /secret-tool isn't installed/i, () => 'Installe secret-tool (libsecret), puis réessaie.'],
      ['E32', /keyring|keychain|could not protect the key|secret service/i, (c) => 'Clé non enregistrée. Réessaie.', true],
      ['E33', /\b40[13]\b|unauthori[sz]ed|(?:invalid|incorrect|bad).{0,6}(?:api.?)?key|refused/i, () => 'Cette clé n’a pas marché. Recopie-la et réessaie.'],
      ['E34', DISK_FULL, () => 'Disque plein : libère de la place pour la clé.'],
      ['E35', NO_ACCESS, () => 'La clé n’est pas enregistrée. Réessaie.', true],
      ['E36', NET, () => 'Clé impossible à vérifier. Vérifie Internet.'],
    ],
  },
  update: {
    code: 'E40',
    unknown: () => 'La mise à jour a échoué (E40). Réessaie plus tard.',
    known: [
      ['E41', /signature|minisign/i, () => 'Mise à jour refusée par le contrôle. Réessaie plus tard.', true],
      ['E42', DISK_FULL, () => 'Disque plein : libère de la place pour la mise à jour.'],
      ['E43', NO_ACCESS, () => 'Je n’ai pas pu remplacer l’appli. Réinstalle-la.', true],
      ['E44', /valid release JSON|platform .{0,40}not found|\b404\b/i, () => 'Mises à jour impossibles à vérifier. Vérifie Internet.'],
      ['E45', NET, () => 'La mise à jour n’a pas été téléchargée. Vérifie Internet.'],
    ],
  },
  hearing: {
    code: 'E50',
    unknown: () => 'Je n’ai pas pu écouter (E50). Réessaie.',
    known: [
      ['E51', /onnx|parakeet|voice model|model (?:file|load|missing|not found)/i, () => 'Mon modèle vocal n’a pas chargé. Redémarre Jarvis.', true],
      ['E52', NET, () => 'La reconnaissance vocale a besoin d’Internet. Réessaie.'],
    ],
  },
  screen: {
    code: 'E60',
    unknown: () => 'La capture d’écran a échoué (E60). Réessaie.',
    known: [
      ['E61', /screen recording|not authori[sz]ed|permission|denied/i, () => 'Il me faut l’autorisation d’enregistrer l’écran.'],
      ['E62', /timed? ?out|didn't answer/i, () => 'La capture d’écran a pris trop de temps. Réessaie.'],
    ],
  },
  diagnostics: {
    code: 'E70',
    unknown: () => 'Diagnostic non enregistré (E70). Réessaie.',
    known: [
      ['E71', DISK_FULL, () => 'Disque plein : pas de place pour le diagnostic.'],
      ['E72', NO_ACCESS, () => 'Je ne peux pas écrire le diagnostic à cet endroit.'],
    ],
  },
};
export const AREA_NAMES = Object.keys(AREAS);

// A name for a line (a provider, the key store): ours, but anything that isn't one short plain phrase is left out.
const name = (v, fallback) => (typeof v === 'string' && /^[A-Za-z][\w .()-]{0,23}$/.test(v) ? v : fallback);
const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// A long name would wrap the row: say the line without one.
const limit = (a, copy) => (!a.guide ? MAX_LINE : copy ? GUIDE_LINKED : GUIDE_LINE);
const fitter = (ctx) => {
  const c = { who: name(ctx.who, 'l’IA'), store: name(ctx.store, '') };
  return (line, max) => { const t = line(c); return upper(t.length <= max ? t : line({ who: 'l’IA', store: '' })); };
};

const FIELDS = ['code', 'reason', 'status', 'detail', 'returning', 'retried', 'callbackToExchangeMs'];
// What went wrong, in full: each error in the chain as "Name: message [fields]", then the stack. Patterns read the
// summary only (a stack is file paths, which match words by accident).
function describe(err) {
  if (err == null || err === '') return { summary: 'unknown error', raw: 'unknown error' };
  if (typeof err !== 'object') { const s = String(err); return { summary: s.slice(0, 2000), raw: s.slice(0, 6000) }; }
  const parts = [];
  for (let e = err, n = 0; e != null && n < 4; e = e.cause, n++) {
    if (typeof e !== 'object') { parts.push(String(e)); break; }
    const fields = FIELDS.filter((k) => e[k] != null && e[k] !== '' && typeof e[k] !== 'object').map((k) => `${k}=${e[k]}`).join(' ');
    parts.push(`${e.name && e.name !== 'Error' ? `${e.name}: ` : ''}${e.message ?? ''}${fields ? ` [${fields}]` : ''}`);
  }
  const summary = (parts.join(' <- ') || 'unknown error').slice(0, 2000);
  const stack = typeof err.stack === 'string' ? err.stack.split('\n').filter((l) => /^\s+at /.test(l)).slice(0, 12).join('\n') : '';
  return { summary, raw: `${summary}${stack ? `\n${stack}` : ''}`.slice(0, 6000) };
}

/**
 * The line to show for an error. area: one of AREA_NAMES. ctx: { who: the provider's name, store: where keys are kept }.
 * Returns { code, text, known, copy, where, raw }: text is one line of at most MAX_LINE characters (fewer where the
 * setup guide shows it) built only from the table above; copy says whether to offer Copy details; raw is the full error, for the log and Copy details.
 */
export function explain(area, err, ctx = {}) {
  const a = AREAS[area] ?? AREAS.reply;
  const { summary, raw } = describe(err);
  const fit = fitter(ctx);
  for (const [code, spot, line, copy = false, where = null] of a.known) {
    if (typeof spot === 'function' ? spot(err, summary) : spot.test(summary)) return { code, text: fit(line, limit(a, copy)), known: true, copy, where, raw };
  }
  return { code: a.code, text: fit(a.unknown, limit(a, true)), known: false, copy: true, where: null, raw };
}

/** Every line there is, as worded for `ctx`: [{ area, code, text, copy, max }]. For checking them all at once. */
export function everyLine(ctx = {}) {
  const fit = fitter(ctx);
  return Object.entries(AREAS).flatMap(([area, a]) => [
    { area, code: a.code, text: fit(a.unknown, limit(a, true)), copy: true, max: limit(a, true) },
    ...a.known.map(([code, , line, copy = false]) => ({ area, code, text: fit(line, limit(a, copy)), copy, max: limit(a, copy) })),
  ]);
}

/** What Copy details puts on the clipboard: enough to trace the error, with keys, tokens and names scrubbed. */
export function detailsText(problem, { version = '0.0.0', os = '' } = {}, scrub = {}) {
  const at = new Date(problem?.at ?? Date.now()).toISOString();
  return redact([
    `Jarvis error ${problem?.code ?? '?'} (${problem?.area ?? '?'})`,
    `Version: ${version}`,
    `OS: ${os}`,
    `Time: ${at}`,
    `Shown: ${problem?.text ?? ''}`,
    '',
    String(problem?.raw ?? 'unknown error').slice(0, 6000),
  ].join('\n'), scrub);
}
