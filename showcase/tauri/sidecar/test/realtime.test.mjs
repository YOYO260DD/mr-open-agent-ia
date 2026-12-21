import test from 'node:test';
import assert from 'node:assert/strict';
import { createRealtime, realtimeReason, realtimeTools, sessionConfig, upsample16to24 } from '../realtime.mjs';
import { FALLBACK, liveErrorText } from '../livecall.mjs';

class FakeWS {
  static last;
  constructor(url, opts) { this.url = url; this.opts = opts; this.sent = []; this.readyState = 1; FakeWS.last = this; }
  send(s) { this.sent.push(JSON.parse(s)); }
  close() {}
  srv(m) { this.onmessage({ data: JSON.stringify(m) }); }
}

test('session config: 24 kHz pcm both ways, server VAD that interrupts, tools in Realtime shape', () => {
  const tools = realtimeTools([{ functionDeclarations: [{ name: 'web_search', description: 'd', parametersJsonSchema: { type: 'object' }, behavior: 'NON_BLOCKING' }] }]);
  assert.deepEqual(tools, [{ type: 'function', name: 'web_search', description: 'd', parameters: { type: 'object' } }]);
  const s = sessionConfig({ model: 'gpt-realtime-2.1', instructions: 'hi', tools });
  assert.equal(s.type, 'realtime');
  assert.deepEqual(s.audio.input.format, { type: 'audio/pcm', rate: 24000 });
  assert.equal(s.audio.input.turn_detection.interrupt_response, true);
  assert.equal(s.audio.output.format.rate, 24000);
});

test('errors: bad key and spending limit fall back to Local, others ask', () => {
  assert.equal(realtimeReason({ code: 'invalid_api_key', message: 'Incorrect API key provided' }), 'rt_key');
  assert.equal(realtimeReason({ code: 'insufficient_quota', message: 'You exceeded your current quota' }), 'rt_quota');
  assert.equal(realtimeReason('429 Too Many Requests'), 'rt_quota');
  assert.equal(realtimeReason({ code: 'invalid_value', message: 'bad param' }), null);
  assert.ok(FALLBACK.has('rt_key') && FALLBACK.has('rt_quota') && !FALLBACK.has('rt_dropped'));
  assert.match(liveErrorText('rt_quota'), /mode Local/);
});

test('upsample: 3 samples out for 2 in', () => {
  const b = Buffer.alloc(320); // 10 ms at 16 kHz
  assert.equal(upsample16to24(b).length, 480);
});

test('events map to the live.mjs ones; speech_started cuts her off; tools answered then a new response', async () => {
  const ev = [];
  const rt = createRealtime({ emit: (e) => ev.push(e), key: 'sk-test', systemInstruction: 'S', tools: () => [], WebSocketImpl: FakeWS });
  await rt.start();
  const ws = FakeWS.last;
  assert.equal(ws.opts.headers.Authorization, 'Bearer sk-test');
  ws.onopen();
  assert.equal(ws.sent[0].type, 'session.update');
  ws.srv({ type: 'session.updated' });
  assert.equal(rt.state, 'listening');
  ws.srv({ type: 'input_audio_buffer.speech_started' });
  assert.ok(ev.some((e) => e.type === 'turn'));
  ws.srv({ type: 'response.created' });
  ws.srv({ type: 'response.output_audio.delta', delta: 'AAAA' });
  assert.deepEqual(ev.at(-1), { type: 'audio', id: 'live-0', rate: 24000, pcm: 'AAAA' });
  ws.srv({ type: 'input_audio_buffer.speech_started' });
  assert.ok(ev.some((e) => e.type === 'interrupted'));
  assert.equal(ws.sent.at(-1).type, 'response.cancel');
  ws.srv({ type: 'response.done', response: { status: 'cancelled' } });
  ws.srv({ type: 'response.function_call_arguments.done', call_id: 'c1', name: 'web_search', arguments: '{"q":"x"}' });
  assert.deepEqual(ev.at(-1), { type: 'toolCall', calls: [{ id: 'c1', name: 'web_search', args: { q: 'x' } }] });
  ws.srv({ type: 'response.done', response: { status: 'completed' } });
  rt.respond([{ id: 'c1', name: 'web_search', response: { output: 'ok' } }]);
  assert.deepEqual(ws.sent.slice(-2).map((m) => m.type), ['conversation.item.create', 'response.create']);
  ws.srv({ type: 'response.done', response: { status: 'failed', status_details: { error: { code: 'insufficient_quota', message: 'quota' } } } });
  assert.equal(ev.find((e) => e.type === 'error').reason, 'rt_quota');
  assert.equal(rt.state, 'closed');
});
