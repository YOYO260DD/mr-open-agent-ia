// Errors as people see them: one short line, never the raw error; the raw error only in Copy details, scrubbed. Run: npm test
import assert from 'node:assert/strict';
import { AREA_NAMES, GUIDE_LINE, GUIDE_LINKED, MAX_LINE, detailsText, everyLine, explain } from '../errors.mjs';
import { GOOGLE_FREE, GOOGLE_PREPAID, OPENAI_EMPTY } from './quotatexts.mjs';

// ---- every line, under every name it might carry: short, one line, plain words
const NAMES = [undefined, 'ChatGPT', 'Claude', 'OpenAI', 'Anthropic', 'Kimi (Moonshot)', 'Xiaomi (MiMo)', 'Hugging Face', 'A Provider With A Very Long Name Indeed', '{"x":1}\n<b>"hi"</b> 500'];
const STORES = [undefined, 'Keychain', 'keyring'];
const allowed = new Set();
for (const who of NAMES) for (const store of STORES) {
  for (const { area, code, text, copy, max } of everyLine({ who, store })) {
    const at = `${area} ${code} "${text}"`;
    // The setup guide shows sign-in and key errors on one row, with Copy details beside the ones that have it.
    assert.equal(max, !['sign-in', 'key'].includes(area) ? MAX_LINE : copy ? GUIDE_LINKED : GUIDE_LINE);
    assert.ok(text.length <= max, `${at} is ${text.length} characters, over ${max}`);
    assert.ok(text.length >= 12 && /[.!?]$/.test(text), `${at} is a sentence`);
    assert.doesNotMatch(text, /[\n\r\t{}[\]"`<>\\]/, `${at} is one line of plain words`);
    assert.doesNotMatch(text, /\b\d{3}\b/, `${at} has no status number`);
    assert.match(text, /^[A-Z]/, `${at} starts with a capital`);
    allowed.add(text);
  }
}
assert.deepEqual([MAX_LINE, GUIDE_LINE, GUIDE_LINKED], [60, 55, 41]);
assert.deepEqual(AREA_NAMES, ['sign-in', 'reply', 'key', 'update', 'hearing', 'screen', 'diagnostics']);
const lines = everyLine({ who: 'ChatGPT' });
assert.equal(new Set(lines.map((l) => l.code)).size, lines.length, 'each cause has its own code');
for (const l of lines) assert.match(l.code, /^E[1-7][0-9A-F]$/);

// ---- a cause Jarvis doesn't know: the area's code in the line, and Copy details offered
for (const area of AREA_NAMES) {
  const p = explain(area, new Error('zxqv never seen before'), { who: 'ChatGPT' });
  assert.equal(p.known, false);
  assert.equal(p.copy, true);
  assert.match(p.code, /^E[1-7]0$/);
  assert.ok(p.text.includes(`(${p.code})`), `${area}: "${p.text}" carries its code`);
  assert.match(p.raw, /zxqv never seen before/, 'the raw error is kept for the log');
}
assert.equal(explain('sign-in', 'zxqv').text, "La connexion a échoué (E10). Réessaie.");
assert.equal(explain('no such area', 'zxqv').code, 'E20', 'an unknown area is worded as a reply');

// ---- nasty input never reaches the line
const circular = {}; circular.self = circular;
const NASTY = [
  '{ "error": { "message": "Incorrect thing", "type": "weird_error", "param": null, "code": "nope" } }',
  '<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center><hr>cloudflare</body></html>',
  'TypeError: Cannot read properties of undefined (reading \'x\')\n    at prompt (file:///Applications/Jarvis.app/sidekick.mjs:882:17)\n    at async run (node:internal/x:1:1)',
  'x'.repeat(5000),
  `zxqv ${'{"a":"b"},'.repeat(600)}`,
  '', null, undefined, 0, 404, NaN, {}, [], circular, { message: { nested: '"quoted"' } }, Symbol('s').toString(), () => 'fn',
  Object.assign(new Error('line one\nline two "quoted" {brace} `tick` 503'), { cause: { message: 'inner\n<b>html</b>' } }),
  Object.assign(new Error('zxqv'), { cause: 'a string cause', code: { toString() { return '{}'; } } }),
];
for (const area of [...AREA_NAMES, 'nope']) for (const bad of NASTY) for (const who of ['ChatGPT', bad]) {
  const p = explain(area, bad, { who, store: who });
  assert.ok(allowed.has(p.text) || everyLine({ who, store: who }).some((l) => l.text === p.text), `${area}: "${p.text}" is one of the fixed lines`);
  assert.ok(p.text.length <= MAX_LINE);
  assert.ok(!p.copy || !['sign-in', 'key'].includes(area) || p.text.length <= GUIDE_LINKED, `${area}: "${p.text}" leaves room for Copy details`);
  assert.doesNotMatch(p.text, /[\n{}"<>`]/);
  assert.equal(typeof p.raw, 'string');
  assert.ok(p.raw.length <= 6000);
}

// ---- issue #17: OpenAI refused the one-time code
const seventeen = 'ChatGPT token exchange failed (400): {\n  "error": "invalid_grant"\n}';
for (const err of [
  new Error(seventeen), seventeen,
  // gg-core's typed error, as thrown after the fix
  Object.assign(new Error('ChatGPT token exchange failed (400): invalid_grant'), { name: 'ChatGPTSignInError', reason: 'invalid_grant', status: 400, detail: 'Invalid authorization code', retried: true, returning: false, callbackToExchangeMs: 412 }),
]) {
  const p = explain('sign-in', err, { who: 'ChatGPT' });
  assert.deepEqual([p.code, p.text, p.known, p.copy], ['E13', "Connexion à ChatGPT inachevée. Réessaie.", true, true]);
}
const typed = explain('sign-in', Object.assign(new Error('ChatGPT token exchange failed (400): invalid_grant'), { name: 'ChatGPTSignInError', reason: 'invalid_grant', status: 400, detail: 'Invalid authorization code', retried: true, returning: false, callbackToExchangeMs: 412 }));
assert.match(typed.raw, /reason=invalid_grant status=400 detail=Invalid authorization code returning=false retried=true callbackToExchangeMs=412/, 'what OpenAI said is in the details');

// ---- known causes, by area
const fetchFailed = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND auth.openai.com'), { code: 'ENOTFOUND' }) });
const planOff = Object.assign(new Error("ChatGPT plan use isn't enabled for GG Coder. Allow Use your ChatGPT plan, or add an OpenAI API key."), { name: 'ChatGPTPlanNotEnabledError' });
const CASES = [
  ['sign-in', planOff, 'ChatGPT', "Ton forfait ChatGPT ne va pas ici. Prends une clé API."],
  ['sign-in', fetchFailed, 'ChatGPT', "ChatGPT ne répond pas. Vérifie Internet."],
  ['sign-in', new Error("ChatGPT sign-in didn't come back from the browser. Try again."), 'ChatGPT', "ChatGPT n’a pas répondu dans le navigateur. Réessaie."],
  ['sign-in', new Error('Sign-in listener closed without a callback.'), 'ChatGPT', "ChatGPT n’a pas répondu dans le navigateur. Réessaie."],
  ['sign-in', new Error('Sign-in cancelled.'), 'Claude', "Connexion annulée."],
  ['sign-in', Object.assign(new Error('ChatGPT sign-in was cancelled.'), { name: 'AbortError' }), 'ChatGPT', "Connexion annulée."],
  ['sign-in', new Error('ChatGPT token exchange failed (401): invalid_client'), 'ChatGPT', "ChatGPT : réglage inachevé. Réessaie."],
  ['sign-in', new Error('That was a different ChatGPT account. Continue with ChatGPT again to connect it.'), 'ChatGPT', "C’était un autre compte ChatGPT. Réessaie."],
  ['sign-in', new Error('ChatGPT ID token nonce mismatch.'), 'ChatGPT', "ChatGPT a mal répondu. Réessaie."],
  ['sign-in', new Error("Claude sign-in didn't finish. Try again."), 'Claude', "Connexion à Claude inachevée. Réessaie."],
  ['reply', new Error('401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}'), 'Anthropic', 'Ma connexion à Anthropic est coupée. Reconnecte-toi.'],
  ['reply', new Error('Not logged in'), 'OpenAI', "Ma connexion à OpenAI est coupée. Reconnecte-toi."],
  ['reply', new Error('429 Too Many Requests: rate limit reached'), 'OpenAI', "La limite de ce modèle est atteinte. Prends-en un autre."],
  ['reply', new Error('You exceeded your current quota (insufficient_quota)'), 'OpenAI', "Ce compte n’a plus de crédit. Recharge ou change de modèle."],
  // #60: Google's free allowance used up says "billing" too, but nobody is out of credit.
  ['reply', new Error(GOOGLE_FREE), 'Gemini', "La limite de ce modèle est atteinte. Prends-en un autre."],
  ['reply', new Error(GOOGLE_PREPAID), 'Gemini', "Ce compte n’a plus de crédit. Recharge ou change de modèle."],
  ['reply', new Error('Gemini API error (402): {"error":{"code":402,"status":"RESOURCE_EXHAUSTED"}}'), 'Gemini', "Ce compte n’a plus de crédit. Recharge ou change de modèle."],
  ['reply', new Error(OPENAI_EMPTY), 'OpenAI', "Ce compte n’a plus de crédit. Recharge ou change de modèle."],
  ['reply', new Error('Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.'), 'Anthropic', "Ce compte n’a plus de crédit. Recharge ou change de modèle."],
  ['reply', new Error('529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'), 'Anthropic', 'Anthropic a un problème en ce moment. Réessaie bientôt.'],
  ['reply', new Error('prompt is too long: 250000 tokens > 200000 maximum'), 'Anthropic', "La discussion est trop longue. Commences-en une nouvelle."],
  ['reply', new Error('The model `gpt-9` does not exist or you do not have access to it.'), 'OpenAI', "Ce modèle n’est pas disponible. Prends-en un autre."],
  ['reply', fetchFailed, 'Kimi (Moonshot)', "Kimi (Moonshot) ne répond pas. Vérifie Internet."],
  ['reply', new Error('Claude Code is updating. Ask me again in a minute.'), 'Anthropic', "Claude Code se met à jour. Réessaie dans une minute."],
  ['reply', new Error("Claude Code didn't update: fetch failed"), 'Anthropic', 'Anthropic ne répond pas. Vérifie Internet.'],
  ['reply', new Error('API Error: Output blocked by content filtering policy'), 'Anthropic', 'Le filtre de Anthropic a bloqué la réponse. Reformule.'],
  ['reply', new Error('finish_reason: content_filter'), 'OpenAI', "Le filtre de OpenAI a bloqué la réponse. Reformule."],
  // #107: a model on this computer that didn't load was "Something went wrong (E20)", or "check your internet".
  ['reply', new Error('400 No models loaded. Please load a model in the developer page or use the `lms load` command.'), 'Local', "Le modèle n’a pas chargé. Prends-en un plus petit."],
  ['reply', new Error('500 model requires more system memory (9.1 GiB) than is available (4.2 GiB)'), 'Local', "Le modèle n’a pas chargé. Prends-en un plus petit."],
  ['reply', new Error('500 timed out waiting for llama runner to start - progress 0.00'), 'Local', "Le modèle n’a pas chargé. Prends-en un plus petit."],
  ['reply', new Error('CUDA error: out of memory'), 'Local', "Le modèle n’a pas chargé. Prends-en un plus petit."],
  ['reply', new Error('400 the request exceeds the available context size, try increasing it'), 'Local', "La discussion est trop longue. Commences-en une nouvelle."],
  ['key', new Error('keychain unavailable'), 'x', "Clé non enregistrée. Réessaie.", 'Keychain'],
  ['key', new Error("the keyring didn't answer (Cannot autolaunch D-Bus); a keyring app such as GNOME Keyring or KWallet needs to be running"), 'x', "Clé non enregistrée. Réessaie.", 'keyring'],
  ['key', new Error('Windows could not protect the key'), 'x', "Clé non enregistrée. Réessaie."],
  ['key', new Error("secret-tool isn't installed (it comes in libsecret-tools on Debian and Ubuntu, libsecret on Fedora and Arch)"), 'x', "Installe secret-tool (libsecret), puis réessaie.", 'keyring'],
  ['key', new Error('401 Incorrect API key provided'), 'x', "Cette clé n’a pas marché. Recopie-la et réessaie."],
  ['key', Object.assign(new Error("EACCES: permission denied, open '/Users/jane/.gg/auth.json'"), { code: 'EACCES' }), 'x', "La clé n’est pas enregistrée. Réessaie."],
  ['update', 'error sending request for url (https://github.com/EricTechPro/jarvis/releases/latest/download/latest.json)', 'x', "La mise à jour n’a pas été téléchargée. Vérifie Internet."],
  ['update', 'Could not fetch a valid release JSON from the remote', 'x', "Mises à jour impossibles à vérifier. Vérifie Internet."],
  ['update', 'The signature verification failed', 'x', "Mise à jour refusée par le contrôle. Réessaie plus tard."],
  ['update', 'Permission denied (os error 13)', 'x', "Je n’ai pas pu remplacer l’appli. Réinstalle-la."],
  ['update', 'No space left on device (os error 28)', 'x', "Disque plein : libère de la place pour la mise à jour."],
  ['hearing', 'The network connection was lost.', 'x', "La reconnaissance vocale a besoin d’Internet. Réessaie."],
  ['hearing', 'Load model from parakeet.onnx failed', 'x', "Mon modèle vocal n’a pas chargé. Redémarre Jarvis."],
  ['screen', new Error('Screen Recording permission is off'), 'x', "Il me faut l’autorisation d’enregistrer l’écran."],
  ['screen', new Error("Jarvis didn't answer in time."), 'x', "La capture d’écran a pris trop de temps. Réessaie."],
  ['diagnostics', Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }), 'x', "Disque plein : pas de place pour le diagnostic."],
  ['diagnostics', Object.assign(new Error("EACCES: permission denied, open '/Users/jane/Downloads/jarvis-diagnostics.log'"), { code: 'EACCES' }), 'x', "Je ne peux pas écrire le diagnostic à cet endroit."],
];
for (const [area, err, who, text, store] of CASES) {
  const p = explain(area, err, { who, store });
  assert.equal(p.text, text, `${area}: ${String(err?.message ?? err).slice(0, 60)}`);
  assert.equal(p.known, true);
  assert.ok(!p.text.includes(`(${p.code})`), 'a known cause needs no code in its line');
}
// Where to fix it, for the lines whose fix is on the Model page.
assert.equal(explain('reply', new Error('Not logged in')).where, 'model');
assert.equal(explain('reply', fetchFailed).where, null);
// Words in a stack's file paths don't pick a cause.
const pathy = new Error('zxqv');
pathy.stack = 'Error: zxqv\n    at f (/Users/jane/network/quota/401/keychain.mjs:1:1)';
assert.equal(explain('reply', pathy).known, false);
assert.match(explain('reply', pathy).raw, /keychain\.mjs/, 'the stack is still in the details');

// ---- Copy details: enough to trace it, nothing secret
const who = { home: '/Users/jane', user: 'jane' };
const leaky = new Error('POST https://api.example.com/v1?api_key=SECRETVALUE failed for jane.doe@example.com with Authorization: Bearer abcdefghijklmnop123456 and sk-ant-REDACTME1234567890abcdef and eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJlLXZhbHVl in /Users/jane/.gg/auth.json {"refresh_token":"rt-0123456789"}');
const problem = { ...explain('sign-in', leaky, { who: 'ChatGPT' }), area: 'sign-in', at: Date.UTC(2026, 10, 11, 9, 30) };
const details = detailsText(problem, { version: '0.1.40', os: 'macOS 15.1 (darwin arm64)' }, who);
assert.match(details, /^Jarvis error E10 \(sign-in\)\nVersion: 0\.1\.40\nOS: macOS 15\.1 \(darwin arm64\)\nTime: 2026-11-11T09:30:00\.000Z\nShown: La connexion a échoué \(E10\)\. Réessaie\.\n\n/);
for (const secret of ['SECRETVALUE', 'jane.doe', 'abcdefghijklmnop123456', 'REDACTME', 'eyJhbGciOiJSUzI1NiJ9', '/Users/jane', 'rt-0123456789']) assert.ok(!details.includes(secret), `${secret} is scrubbed`);
assert.match(details, /POST https:\/\/api\.example\.com\/v1\?api_key=<redacted> failed for <email>/);
assert.ok(detailsText({ ...problem, raw: 'y'.repeat(20000) }, {}, who).length < 6400, 'details stay a pasteable size');
assert.match(detailsText(undefined), /^Jarvis error \? \(\?\)/, 'nothing to report still makes text');

// Regression: prompt() kept readyAgent()'s message in a local `problem`, hiding problem(), so a failed request
// crashed with "problem is not a function" instead of saying what went wrong.
{
  const side = (await import('node:fs')).readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
  assert.deepEqual(side.split('\n').flatMap((l, i) => (/\b(const|let|var)\s+problem\b/.test(l) ? [i + 1] : [])), [], 'nothing in sidekick.mjs hides problem()');
}

console.log('errors tests: passed');
