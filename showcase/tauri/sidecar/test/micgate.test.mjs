// The Windows microphone (#109): a take, wake listening and a Live call open it and report what Windows answers. The
// privacy switches in the registry are read only for --perms and --devices, and never stop anyone from talking.
// The calls are Windows-only code, so this reads the voice helper's source. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = (f) => fs.readFileSync(new URL(`../../src-tauri/voice-win/src/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const main = src('main.rs').split('#[cfg(test)]\nmod tests')[0];
const audio = src('audio.rs');
/** A function's body, from its signature to the closing brace at the same indent. */
function body(text, name) {
  const m = text.match(new RegExp(`^( *)(?:pub )?fn ${name}\\b[^]*?\\n\\1\\}`, 'm'));
  assert.ok(m, `fn ${name} is there`);
  return m[0];
}
const count = (text, re) => (text.match(re) ?? []).length;

// Each way of listening opens the microphone, and none of them asks the switches first.
for (const [name, opens] of [
  ['arm', /self\.open_audio\(\)/],
  ['show_listening', /self\.start_audio\(\)/],
  ['start_wake', /self\.open_audio\(\)/],
  ['set_live_capture', /audio::open_live_mic\(/],
]) assert.match(body(main, name), opens, `${name} opens the microphone`);
for (const name of ['arm', 'show_listening', 'open_audio', 'start_audio', 'wake_allowed', 'start_wake', 'set_live_capture']) {
  assert.doesNotMatch(body(main, name), /mic_allowed|mic_switched_off|mic_usable|consent_off/, `${name} doesn't ask the switches`);
}

// --perms and --devices are the only readers, and a switch that says no is checked against the microphone.
assert.match(body(main, 'mic_allowed'), /keys::mic_usable\(keys::mic_switched_off\(\), audio::mic_opens\)/);
assert.equal(count(main, /mic_switched_off\(/g), 1, 'read in one place');
assert.equal(count(main, /(?<!fn )mic_allowed\(\)/g), 2, 'used by --perms and --devices only');
assert.match(body(main, 'main'), /"--perms"\) \{\n[^\n]*if mic_allowed\(\) \{ "granted" \} else \{ "denied" \}/);

// That check opens the stream without starting it, so asking never records.
assert.match(body(audio, 'mic_opens'), /build_mic\(/);
for (const name of ['mic_opens', 'build_mic']) assert.doesNotMatch(body(audio, name), /\.play\(\)/, `${name} doesn't record`);
assert.match(body(audio, 'open_mic'), /build_mic\(sink\)\?;\n\s*stream\.play\(\)/, 'a take does start it');

// The switch rule is given the whole-PC and desktop-apps values, not the Store-apps one.
const read = body(src('keys.rs'), 'mic_switched_off');
assert.match(read, /consent_off\(value\(HKEY_LOCAL_MACHINE, KEY\)\.as_deref\(\), value\(HKEY_CURRENT_USER, &format!\(r"\{KEY\}\\NonPackaged"\)\)\.as_deref\(\)\)/);
assert.doesNotMatch(read, /value\(HKEY_CURRENT_USER, KEY\)/, 'the Store-apps switch');
console.log('micgate tests: passed');
