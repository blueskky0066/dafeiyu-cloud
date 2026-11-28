import '../scripts/test-network-guard.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {once, EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {mkdtemp, rm} from 'node:fs/promises';
import os, {tmpdir} from 'node:os';
import {join} from 'node:path';

// No real account files or model services are used by these tests.
const dir = await mkdtemp(join(tmpdir(), 'wb-proxy-test-'));
const realHome=os.homedir;os.homedir=()=>dir;
process.env.WB_AUTH_FILE=join(dir,'auth.json');
process.env.WB_CALLS_FILE = join(dir, 'calls.jsonl');
const {createProxyServer, httpsRequest} = await import('./wb-proxy.mjs');
os.homedir=realHome;
test.after(() => rm(dir, {recursive:true, force:true}));
async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}`;
}
const auth = {authorization:'Bearer entrance-key', 'content-type':'application/json'};

test('invalid request targets and non-object JSON are rejected without stopping the server', async t => {
  const server = createProxyServer('entrance-key');
  const base = await listen(t, server);
  const malformed = await new Promise((resolve, reject) => {
    const socket = net.connect(server.address().port, '127.0.0.1');
    let text = '';
    socket.on('error', reject);
    socket.on('data', b => text += b.toString());
    socket.on('end', () => resolve(text));
    socket.on('connect', () => socket.end('GET http://[ HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n'));
  });
  assert.match(malformed, /^HTTP\/1.1 400 /);
  for (const path of ['/v1/chat/completions', '/v1/responses', '/v1/cpa/proxy/v1/chat/completions']) {
    for (const body of ['null', '[]', 'true', '123', '"text"', '{', '{"model":{}}', '{"stream":"yes"}', '{"messages":[null]}', '{"messages":{}}', '{"tools":{}}', '{"input":false}']) {
      const response = await fetch(base + path, {method:'POST', headers:auth, body});
      assert.equal(response.status, 400, `${path}: ${body}`);
      await response.text();
    }
  }
  assert.equal((await fetch(base + '/v1/models')).status, 401);
  assert.equal((await fetch(base + '/v1/models', {headers:auth})).status, 200);
});

test('aborting a partially received request does not reject outside the request handler', async t => {
  const server = createProxyServer('entrance-key');
  const base = await listen(t, server);
  const socket = net.connect(server.address().port, '127.0.0.1');
  await once(socket, 'connect');
  socket.write('POST /v1/chat/completions HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer entrance-key\r\nContent-Length: 1000\r\n\r\n{');
  await new Promise(resolve => setTimeout(resolve, 20));
  socket.destroy();
  await once(socket, 'close');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await fetch(base + '/v1/models', {headers:auth})).status, 200);
});

test('CPA and Grok authenticate upstream independently and preserve JSON and SSE', async t => {
  const received = [];
  const upstream = http.createServer(async (req, res) => {
    let body = ''; for await (const b of req) body += b;
    received.push({authorization:req.headers.authorization, apiKey:req.headers['x-api-key'], body});
    if (req.headers.authorization !== 'Bearer upstream-key') { res.writeHead(401); res.end(); return; }
    if (body && JSON.parse(body).stream) {
      res.writeHead(200, {'content-type':'text/event-stream'});
      res.end('data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: [DONE]\n\n');
    } else { res.writeHead(200, {'content-type':'application/json'}); res.end('{"ok":true}'); }
  });
  const upstreamBase = await listen(t, upstream);
  const keys = ['CPA_BASE','GROK_BASE','CPA_CLIENT_KEY','GROK_CLIENT_KEY'];
  const previous = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  t.after(() => { for (const k of keys) if (previous[k] === undefined) delete process.env[k]; else process.env[k] = previous[k]; });
  process.env.CPA_BASE = process.env.GROK_BASE = upstreamBase;
  process.env.CPA_CLIENT_KEY = process.env.GROK_CLIENT_KEY = 'upstream-key';
  const base = await listen(t, createProxyServer('entrance-key'));
  for (const provider of ['cpa','grok']) {
    const response = await fetch(`${base}/v1/${provider}/proxy/v1/models`, {headers:{...auth, 'x-api-key':'do-not-forward'}});
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {ok:true});
    const body = JSON.stringify({model:'test', messages:[{role:'user',content:'hello'}], stream:true});
    const stream = await fetch(`${base}/v1/${provider}/proxy/v1/chat/completions`, {method:'POST', headers:auth, body});
    assert.equal(stream.status, 200);
    assert.match(await stream.text(), /data: \[DONE\]/);
    assert.equal(received.at(-1).body, body);
  }
  assert.ok(received.every(r => r.authorization === 'Bearer upstream-key' && r.apiKey === undefined));
});

test('canceling a streamed response closes its upstream and leaves the server usable', async t => {
  let upstreamClosed;
  const closed = new Promise(resolve => upstreamClosed = resolve);
  const upstream = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, {'content-type':'text/event-stream'});
    res.write('data: {"choices":[{"delta":{"content":"first"}}]}\n\n');
    res.on('close', upstreamClosed);
  });
  const previous = process.env.CPA_BASE;
  t.after(() => { if (previous === undefined) delete process.env.CPA_BASE; else process.env.CPA_BASE = previous; });
  process.env.CPA_BASE = await listen(t, upstream);
  const base = await listen(t, createProxyServer('entrance-key'));
  const response = await fetch(base + '/v1/cpa/proxy/v1/chat/completions', {method:'POST', headers:auth, body:'{"stream":true,"messages":[]}'});
  const reader = response.body.getReader();
  assert.equal((await reader.read()).done, false);
  await reader.cancel();
  await Promise.race([closed, new Promise((_,reject) => { const timer = setTimeout(() => reject(Error('upstream not canceled')), 1000); timer.unref(); })]);
  assert.equal((await fetch(base + '/v1/models', {headers:auth})).status, 200);
});

test('forced DNS address supports both Node lookup callback forms', async t => {
  let options;
  t.mock.method(https, 'request', (_url, opts, resolve) => {
    options = opts;
    const request = new EventEmitter();
    request.end = () => queueMicrotask(() => resolve(Readable.from([])));
    return request;
  });
  await httpsRequest('https://example.invalid/', {}, '1.1.1.1');
  const lookup = all => new Promise((resolve, reject) => options.lookup('example.invalid', {all}, (error, addresses, family) => error ? reject(error) : resolve({addresses, family})));
  assert.deepEqual(await lookup(true), {addresses:[{address:'1.1.1.1',family:4}], family:undefined});
  assert.deepEqual(await lookup(false), {addresses:'1.1.1.1', family:4});
});

test('an upstream stream failure terminates only that response', async t => {
  const upstream = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, {'content-type':'text/event-stream'});
    res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
    setTimeout(() => res.destroy(), 20);
  });
  const previous = process.env.CPA_BASE;
  t.after(() => { if (previous === undefined) delete process.env.CPA_BASE; else process.env.CPA_BASE = previous; });
  process.env.CPA_BASE = await listen(t, upstream);
  const base = await listen(t, createProxyServer('entrance-key'));
  const response = await fetch(base + '/v1/cpa/proxy/v1/chat/completions', {method:'POST', headers:auth, body:'{"stream":true,"messages":[]}'});
  await assert.rejects(response.text());
  assert.equal((await fetch(base + '/v1/models', {headers:auth})).status, 200);
});
