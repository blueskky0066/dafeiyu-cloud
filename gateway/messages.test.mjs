import '../scripts/test-network-guard.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import os from 'node:os';
import { once, EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = await mkdtemp(join(tmpdir(), 'wb-messages-'));
process.env.WB_AUTH_FILE = join(dir, 'auth.json');
process.env.WB_CALLS_FILE = join(dir, 'calls.jsonl');
process.env.WB_KEYS_FILE = join(dir, 'keys.json');
await writeFile(process.env.WB_AUTH_FILE, JSON.stringify({ accessToken: 'synthetic' }));
const home = os.homedir;
os.homedir = () => dir;
const { createProxyServer } = await import('./wb-proxy.mjs');
os.homedir = home;
test.after(() => rm(dir, { recursive: true, force: true }));

const frame = data => `data: ${JSON.stringify(data)}\r\n\r\n`;
const choice = (delta, finish_reason) => frame({ choices: [{ index: 0, delta, finish_reason }] });
const done = 'data: [DONE]\r\n\r\n';
const headers = { authorization: 'Bearer entrance', 'content-type': 'application/json' };
const tool = (index, args, identity = {}) => ({
  index, ...('id' in identity ? { id: identity.id } : {}),
  function: { arguments: args, ...('name' in identity ? { name: identity.name } : {}) },
});

async function fixture(t, body, { createUpstream } = {}) {
  let requests = 0, forwarded;
  t.mock.method(https, 'request', (url, _options, callback) => {
    const infer = String(url).includes('/v2/chat/');
    const req = new EventEmitter();
    req.write = bytes => { if (infer) forwarded = JSON.parse(bytes); };
    req.destroy = () => {};
    req.end = () => queueMicrotask(() => {
      let stream;
      if (infer) {
        requests++;
        const bytes = Buffer.from(body);
        stream = createUpstream?.() || Readable.from(Array.from(bytes, byte => Buffer.of(byte)));
      } else {
        stream = Readable.from([JSON.stringify({ code: 0, data: { Response: { Data: { Accounts: [{ CapacityRemain: 100 }] } } } })]);
      }
      stream.statusCode = 200;
      callback(stream);
    });
    return req;
  });
  const server = createProxyServer('entrance');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, stream, extra = {}, options = {}) => fetch(base + path, {
    method: 'POST', headers, body: JSON.stringify({ model: 'fixture', stream, messages: [{ role: 'user', content: 'test' }], ...extra }),
    ...options,
  });
  return { post, base, requests: () => requests, forwarded: () => forwarded };
}
const events = async res => (await res.text()).split('\n')
  .filter(line => line.startsWith('data: ')).map(line => line.slice(6))
  .map(text => text === '[DONE]' ? text : JSON.parse(text));

test('Messages isolates tool block indexes across interleaved deltas and preserves UTF-8 and usage', async t => {
  const sse = choice({ reasoning_content: '思考' }) + choice({ content: '说明🙂' })
    + choice({ tool_calls: [tool(0, '{"a":', { id: 'a', name: 'lookup' }), tool(1, '{"b":', { id: 'b', name: 'search' })] })
    + choice({ tool_calls: [tool(1, '2}'), tool(0, '1}')] }, 'tool_calls')
    + frame({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 7 } }) + done;
  const f = await fixture(t, sse);
  const streamed = await f.post('/v1/messages', true);
  assert.equal(streamed.status, 200);
  const all = await events(streamed);
  const starts = all.filter(e => e.type === 'content_block_start');
  const deltas = all.filter(e => e.type === 'content_block_delta');
  const stops = all.filter(e => e.type === 'content_block_stop');
  assert.deepEqual(starts.map(e => [e.index, e.content_block.type, e.content_block.id]), [
    [0, 'thinking', undefined], [1, 'text', undefined], [2, 'tool_use', 'a'], [3, 'tool_use', 'b'],
  ]);
  assert.equal(deltas.find(e => e.index === 1).delta.text, '说明🙂');
  assert.deepEqual(stops.map(e => e.index), [0, 1, 2, 3]);
  for (const [index, expected] of [[2, { a: 1 }], [3, { b: 2 }]]) {
    assert.deepEqual(JSON.parse(deltas.filter(e => e.index === index).map(e => e.delta.partial_json).join('')), expected);
  }
  assert.equal(all.at(-1).type, 'message_stop');
  assert.equal(all.at(-2).delta.stop_reason, 'tool_use');
  assert.deepEqual(all.at(-2).usage, { input_tokens: 5, output_tokens: 7 });
  const json = await (await f.post('/messages', false)).json();
  assert.deepEqual(json.content.filter(e => e.type === 'tool_use').map(e => [e.id, e.input]), [['a', { a: 1 }], ['b', { b: 2 }]]);
  assert.equal(json.stop_reason, 'tool_use');
  assert.equal(f.requests(), 2);
});

for (const [name, suffix, error] of [
  ['EOF before completion', '', /without a completion marker/],
  ['named error after finish', choice({}, 'stop') + 'event: error\r\ndata: late failure\r\n\r\n' + done, /late failure/],
]) test(`Messages and Chat stream reject ${name}`, async t => {
  const f = await fixture(t, choice({ content: '部分🙂' }) + suffix);
  const msg = await events(await f.post('/v1/messages', true));
  assert.equal(msg.at(-1).type, 'error');
  assert.match(msg.at(-1).error.message, error);
  assert.ok(!msg.some(e => e.type === 'message_stop' || e.type === 'message_delta'));
  const json = await f.post('/v1/messages', false);
  assert.equal(json.status, 502);
  assert.match((await json.json()).error.message, error);
  const chat = await events(await f.post('/v1/chat/completions', true));
  assert.match(chat.at(-1).error.message, error);
  assert.ok(!chat.some(e => e === '[DONE]' || e.choices?.some(c => c.finish_reason)));
  assert.equal(f.requests(), 3);
});

test('an empty DONE is a valid control and Chat preserves finish and trailing usage', async t => {
  const f = await fixture(t, done);
  const all = await events(await f.post('/v1/messages', true));
  assert.deepEqual(all.map(e => e.type), ['message_start', 'message_delta', 'message_stop']);
  assert.deepEqual(await events(await f.post('/v1/chat/completions', true)), ['[DONE]']);
});

test('Chat stream keeps UTF-8, finish and usage on normal completion', async t => {
  const f = await fixture(t, choice({ content: '完整🙂' }) + choice({}, 'stop') + frame({ choices: [], usage: { total_tokens: 3 } }) + done);
  const all = await events(await f.post('/v1/chat/completions', true, { max_completion_tokens: 15, store: true }));
  assert.equal(all[0].choices[0].delta.content, '完整🙂');
  assert.equal(all[1].choices[0].finish_reason, 'stop');
  assert.equal(all[2].usage.total_tokens, 3);
  assert.equal(all[3], '[DONE]');
  assert.equal(f.forwarded().max_tokens, 15);
  assert.ok(!('store' in f.forwarded()));
});

for (const stream of [true, false]) test(`Messages abort closes upstream and does not retry (stream=${stream})`, async t => {
  let opened;
  const started = new Promise(resolve => { opened = resolve; });
  const upstream = new Readable({ read() { this.push(Buffer.from(choice({ content: 'partial' }))); this._read = () => {}; } });
  const closed = new Promise(resolve => upstream.once('close', resolve));
  const f = await fixture(t, '', { createUpstream() { opened(); return upstream; } });
  const controller = new AbortController();
  const request = f.post('/v1/messages', stream, {}, { signal: controller.signal }).catch(e => e);
  await started;
  controller.abort();
  await request;
  await closed;
  assert.equal(f.requests(), 1);
});

test('production key registry and single-model metadata remain available', async t => {
  const f = await fixture(t, done);
  await writeFile(process.env.WB_KEYS_FILE, JSON.stringify({ keys: [{ id: 'fixture', key: 'fixture-key', enabled: true }] }));
  t.after(() => rm(process.env.WB_KEYS_FILE, { force: true }));
  assert.equal((await fetch(f.base + '/v1/models/deepseek-v4.1-flash', { headers })).status, 401);
  const accepted = await fetch(f.base + '/v1/models/deepseek-v4.1-flash', { headers: { 'x-api-key': 'fixture-key' } });
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).id, 'deepseek-v4.1-flash');
  assert.equal(f.requests(), 0);
});

test('Messages rejects completed-looking tool blocks with malformed arguments in both modes', async t => {
  const f = await fixture(t, choice({ tool_calls: [tool(0, '{"bad":', { id: 'broken', name: 'lookup' })] }, 'tool_calls') + done);
  const all = await events(await f.post('/v1/messages', true));
  assert.equal(all.at(-1).type, 'error');
  assert.ok(!all.some(e => e.type === 'message_stop' || e.type === 'content_block_stop'));
  const json = await f.post('/v1/messages', false);
  assert.equal(json.status, 502);
  assert.match((await json.json()).error.message, /not valid JSON/);
});
