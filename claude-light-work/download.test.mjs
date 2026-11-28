import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {download as claudeDownload} from './download.mjs';
import {download as geminiDownload} from '../gemini-light-work/download.mjs';

test('both downloaders retain validated DNS addresses for single and multi-address lookups', async t => {
  const originalLookup = dns.promises.lookup;
  let resolved = [{address:'1.1.1.1',family:4}, {address:'8.8.8.8',family:4}];
  dns.promises.lookup = async () => resolved;
  syncBuiltinESMExports();
  t.after(() => { dns.promises.lookup = originalLookup; syncBuiltinESMExports(); });
  let all = true, calls = 0;
  const transport = (_url, options, receive) => {
    calls++;
    const request = new EventEmitter();
    request.destroy = error => { if (error) request.emit('error', error); request.emit('close'); };
    queueMicrotask(() => options.lookup('files.example.invalid', {all}, (error, addresses, family) => {
      assert.ifError(error);
      if (all) assert.deepEqual(addresses, resolved);
      else { assert.equal(addresses, resolved[0].address); assert.equal(family, 4); }
      const response = Readable.from([Buffer.from('document')]);
      response.statusCode = 200;
      response.on('end', () => request.emit('close'));
      receive(response);
    }));
    return request;
  };
  t.mock.method(http, 'get', transport);
  t.mock.method(https, 'get', transport);
  for (const download of [claudeDownload, geminiDownload]) {
    for (const protocol of ['http','https']) for (all of [true,false]) {
      assert.equal((await download(`${protocol}://files.example.invalid/document.txt`)).toString(), 'document');
    }
    const before = calls;
    resolved = [{address:'127.0.0.1',family:4}];
    await assert.rejects(download('https://files.example.invalid/document.txt'), /不允许访问/);
    assert.equal(calls, before, 'private DNS answers must be rejected before the transport');
    resolved = [{address:'1.1.1.1',family:4}, {address:'8.8.8.8',family:4}];
  }
});
