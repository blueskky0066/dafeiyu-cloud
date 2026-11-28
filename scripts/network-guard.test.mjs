import test from'node:test';import assert from'node:assert/strict';import {execFile}from'node:child_process';import {promisify}from'node:util';
const run=promisify(execFile),guard=new URL('./test-network-guard.mjs',import.meta.url).href;
for(const expression of ["fetch('https://external.invalid/')","http.request('http://external.invalid/')","https.request('https://external.invalid/')","new net.Socket().connect({host:'203.0.113.1',port:443})","new net.Socket().connect('/tmp/guard-test-not-a-real-service')"]){
 test('network guard fails naturally even if caught: '+expression,async()=>{
  // A lower-level tripwire prevents any real network access if the guard breaks.
  const code=`import net from'node:net';import http from'node:http';import https from'node:https';import assert from'node:assert/strict';net.Socket.prototype.connect=function(){throw Error('safe lower-level tripwire');};await import(${JSON.stringify(guard)});try{await ${expression};assert.fail('must reject');}catch(e){assert.equal(e.code,'TEST_EXTERNAL_NETWORK');}`;
  await assert.rejects(run(process.execPath,['--input-type=module','-e',code],{timeout:3000,env:{...process.env,NODE_OPTIONS:''}}),e=>e.code===1&&/TEST_NETWORK_GUARD: 1/.test(e.stderr));
 });
}
test('network guard permits real loopback request and natural server cleanup',async()=>{
 const code=`await import(${JSON.stringify(guard)});const {createServer}=await import('node:http');const server=createServer((q,r)=>r.end('local'));await new Promise(r=>server.listen(0,'127.0.0.1',r));const r=await fetch('http://127.0.0.1:'+server.address().port);if(await r.text()!=='local')throw Error('bad');await new Promise(r=>server.close(r));`;
 const r=await run(process.execPath,['--input-type=module','-e',code],{timeout:3000,env:{...process.env,NODE_OPTIONS:''}});assert.equal(r.stderr,'');
});
