// One OpenAI Realtime call: the same interface and the same emit() events as live.mjs (Gemini Live), so livebrain.mjs
// and livecall.mjs run it unchanged. One WebSocket (Node's global one) to wss://api.openai.com/v1/realtime; mic audio
// goes in as 24 kHz PCM16 (the helper's 16 kHz frames are upsampled here), her voice comes back as 24 kHz PCM16, and
// server VAD decides turns. Errors use their own reasons (rt_key | rt_quota | rt_network | rt_dropped): livecall ends
// the call and, for key and quota (a hard monthly limit), drops back to Classic on its own.
import { limitFrom, isQuota } from './limits.mjs';
import { LIVE_OUT_RATE, val } from './live.mjs';

export const REALTIME_MODELS = ['gpt-realtime-2.1', 'gpt-realtime'];
export const DEFAULT_REALTIME_MODEL = REALTIME_MODELS[0];
export const REALTIME_VOICE = 'marin';
const URL_BASE = 'wss://api.openai.com/v1/realtime';

/** An error (an `error` event, a failed response, an HTTP status text) → rt_key | rt_quota | null. */
export function realtimeReason(err) {
  const l = limitFrom(err);
  if (!l) return null;
  if (l.kind === 'auth') return 'rt_key';
  if (isQuota(l.kind)) return 'rt_quota';
  return null;
}

/** Gemini-shaped declarations ([{functionDeclarations}], livebrain's liveDeclarations) → Realtime tools. */
export const realtimeTools = (decls) => (decls ?? []).flatMap((d) => d.functionDeclarations ?? [])
  .map(({ name, description, parametersJsonSchema }) => ({ type: 'function', name, description, parameters: parametersJsonSchema }));

/** The session.update body for a call. */
export const sessionConfig = ({ model, voice = REALTIME_VOICE, instructions = '', tools = [] }) => ({
  type: 'realtime',
  model,
  instructions,
  output_modalities: ['audio'],
  audio: {
    input: {
      format: { type: 'audio/pcm', rate: 24000 },
      transcription: { model: 'gpt-transcribe' },
      turn_detection: { type: 'server_vad', create_response: true, interrupt_response: true },
    },
    output: { format: { type: 'audio/pcm', rate: LIVE_OUT_RATE }, voice },
  },
  tools,
  tool_choice: 'auto',
});

// 16 kHz PCM16 → 24 kHz PCM16, linear. prev: the last sample of the frame before (no seam between frames).
export function upsample16to24(buf, state = { prev: 0 }) {
  const n = buf.length >> 1, out = Buffer.alloc(Math.floor(n * 3 / 2) * 2);
  const at = (i) => (i < 0 ? state.prev : buf.readInt16LE(i * 2));
  for (let j = 0; j < out.length >> 1; j++) {
    const x = (j * 2) / 3 - 1 / 3, i = Math.floor(x), f = x - i; // centred so frames line up
    out.writeInt16LE(Math.round(at(i) * (1 - f) + at(Math.min(i + 1, n - 1)) * f), j * 2);
  }
  if (n) state.prev = buf.readInt16LE((n - 1) * 2);
  return out;
}

const toBuf = (x) => (typeof x === 'string' ? Buffer.from(x, 'base64') : Buffer.from(x.buffer ?? x, x.byteOffset ?? 0, x.byteLength ?? x.length));

// A handshake that fails gives no status in a WebSocket: one cheap GET says whether it was the key or the quota.
async function probe(key) {
  try {
    const r = await fetch('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${key}` } });
    if (r.ok) return null;
    return realtimeReason(`${r.status} ${await r.text().catch(() => '')}`);
  } catch { return null; }
}

export function createRealtime({ emit, key, model = DEFAULT_REALTIME_MODEL, voice, systemInstruction = '', tools, WebSocketImpl = globalThis.WebSocket }) {
  let ws = null, gen = 0, stopped = true, opened = false;
  let turn = 0, audioOut = false, said = '', heard = '', userTurn = true, active = false, wantResponse = false;
  const up = { prev: 0 };
  const live = { state: 'closed' };
  const setState = (s) => { if (live.state !== s) { live.state = s; emit({ type: 'state', state: s }); } };
  const sendJson = (m) => { if (ws && !stopped && ws.readyState === 1) ws.send(JSON.stringify(m)); };
  const hangUp = () => { stopped = true; gen++; try { ws?.close(); } catch {} ws = null; };
  const fail = (reason, message) => { hangUp(); emit({ type: 'error', reason, message: String(message || reason) }); setState('closed'); };
  // A response can't start while one runs: asked for again at the end of the one running.
  const respondNow = () => { if (active) wantResponse = true; else { active = true; sendJson({ type: 'response.create' }); } };
  const endTurn = () => {
    if (said) emit({ type: 'caption', who: 'jarvis', text: said, done: true });
    if (audioOut) emit({ type: 'audioEnd', id: `live-${turn}` });
    said = ''; audioOut = false; turn++;
  };

  function onMessage(m) {
    switch (m.type) {
      case 'session.updated': if (live.state === 'connecting') setState('listening'); return;
      case 'input_audio_buffer.speech_started':
        if (userTurn) { userTurn = false; emit({ type: 'turn' }); }
        if (audioOut || active) {
          emit({ type: 'interrupted' });
          // shortcut: no conversation.item.truncate (her unheard words stay in context); add it if she "remembers" saying them.
          if (active) sendJson({ type: 'response.cancel' });
          audioOut = false; said = ''; turn++;
        }
        setState('listening');
        return;
      case 'input_audio_buffer.speech_stopped': setState('thinking'); return;
      case 'conversation.item.input_audio_transcription.delta':
        heard += m.delta ?? ''; emit({ type: 'caption', who: 'user', text: heard, done: false }); return;
      case 'conversation.item.input_audio_transcription.completed':
        heard = m.transcript ?? heard;
        if (heard) emit({ type: 'caption', who: 'user', text: heard, done: true });
        heard = ''; return;
      case 'response.created': active = true; return;
      case 'response.output_audio.delta':
        audioOut = true; setState('speaking');
        emit({ type: 'audio', id: `live-${turn}`, rate: LIVE_OUT_RATE, pcm: m.delta });
        return;
      case 'response.output_audio_transcript.delta':
        said += m.delta ?? ''; emit({ type: 'caption', who: 'jarvis', text: said, done: false }); return;
      case 'response.function_call_arguments.done': {
        setState('thinking');
        let args = {};
        try { args = JSON.parse(m.arguments || '{}'); } catch {}
        emit({ type: 'toolCall', calls: [{ id: m.call_id, name: m.name, args }] });
        return;
      }
      case 'response.done': {
        active = false;
        const r = m.response ?? {};
        if (r.status === 'failed') {
          const why = realtimeReason(r.status_details?.error ?? r.status_details);
          if (why) return fail(why, r.status_details?.error?.message ?? why);
        }
        endTurn(); userTurn = true;
        if (wantResponse) { wantResponse = false; respondNow(); } else setState('listening');
        return;
      }
      case 'error': {
        const e = m.error ?? {};
        if (e.code === 'response_cancel_not_active') return; // she had already finished
        const why = realtimeReason(e) ?? (/session/.test(e.code ?? '') ? 'rt_dropped' : null);
        if (why) fail(why, e.message);
        else console.error('[realtime]', e.code, e.message);
      }
    }
  }

  async function open() {
    const g = ++gen;
    setState('connecting');
    const k = val(key);
    if (!k) return fail('rt_key', 'No OpenAI key');
    opened = false;
    let s;
    try { s = new WebSocketImpl(`${URL_BASE}?model=${encodeURIComponent(model)}`, { headers: { Authorization: `Bearer ${k}` } }); } catch (err) { return fail('rt_network', err?.message); }
    ws = s;
    s.onopen = () => {
      if (g !== gen || stopped) return;
      opened = true;
      sendJson({ type: 'session.update', session: sessionConfig({ model, voice, instructions: val(systemInstruction), tools: realtimeTools(val(tools)) }) });
    };
    s.onmessage = (ev) => { if (g !== gen || stopped) return; let m; try { m = JSON.parse(String(ev.data)); } catch { return; } onMessage(m); };
    s.onerror = () => {}; // a close always follows
    s.onclose = async (ev) => {
      if (g !== gen || stopped) return;
      if (!opened) return fail((await probe(k)) ?? 'rt_network', `Realtime handshake failed (${ev?.code ?? '?'})`);
      fail(realtimeReason(ev?.reason) ?? 'rt_dropped', ev?.reason || `The Realtime call closed (code ${ev?.code ?? '?'})`);
    };
  }

  return Object.assign(live, {
    async start() { if (!stopped) return; stopped = false; userTurn = true; active = wantResponse = false; up.prev = 0; await open(); },
    stop() { if (stopped) return; hangUp(); setState('closed'); },
    /** Mic audio: 16 kHz 16-bit mono PCM (the helper's frames), as bytes or base64; sent on at 24 kHz. */
    pushAudio(pcm) { sendJson({ type: 'input_audio_buffer.append', audio: upsample16to24(toBuf(pcm), up).toString('base64') }); },
    pushImage(data, mimeType = 'image/png') {
      sendJson({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: `data:${mimeType};base64,${toBuf(data).toString('base64')}` }] } });
    },
    pushNote(text) {
      sendJson({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: String(text) }] } });
      respondNow();
    },
    /** Tool results: [{id, name, response}], as for Gemini; then she answers. */
    respond(results) {
      for (const { id, response } of results) sendJson({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: id, output: JSON.stringify(response) } });
      respondNow();
    },
  });
}
