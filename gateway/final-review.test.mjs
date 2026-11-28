import '../scripts/test-network-guard.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import {once, EventEmitter, getEventListeners} from 'node:events';
import {Readable} from 'node:stream';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';

const dir = await mkdtemp(join(os.tmpdir(), 'wb-final-review-'));
// Prevent scanning real credentials; all HTTPS requests are mocked in Responses tests.
const realHome = os.homedir;
os.homedir = () => dir;
process.env.WB_AUTH_FILE = join(dir, 'auth.json');
process.env.WB_CALLS_FILE = join(dir, 'calls.jsonl');
await writeFile(process.env.WB_AUTH_FILE, JSON.stringify({accessToken:'fixture-only'}));
const {createProxyServer, citationFilterTransform} = await import('./wb-proxy.mjs');
os.homedir = realHome;
test.after(() => rm(dir, {recursive:true, force:true}));
const headers = {authorization:'Bearer fixture', 'content-type':'application/json'};
async function listen(t, server) {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => {server.closeAllConnections(); server.close(resolve);}));
  return `http://127.0.0.1:${server.address().port}`;
}
function setEnv(t, key, value) { const old=process.env[key]; process.env[key]=value; t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;}); }
const event = delta => `data: ${JSON.stringify({model:'fixture', choices:[{index:0, delta}]})}\n\n`;
const parseEvents = raw => raw.split('\n').filter(s => s.startsWith('data: ')).map(s => JSON.parse(s.slice(6)));
function mockSSE(t, text) {
  t.mock.method(https, 'request', (url, options, callback) => {

    if(String(url).includes('/billing/meter/get-user-resource')){const req=new EventEmitter();req.write=()=>{};req.destroy=()=>{};req.end=()=>queueMicrotask(()=>{const r=Readable.from([JSON.stringify({code:0,data:{Response:{Data:{Accounts:[{CapacityRemain:100}]}}}})]);r.statusCode=200;callback(r);});return req;}
    assert.match(String(url), /\/v2\/chat\/completions$/);
    const req = new EventEmitter(); req.write = () => {};
    req.end = () => queueMicrotask(() => {const res = Readable.from([Buffer.from(text)]); res.statusCode = 200; callback(res);});
    return req;
  });
}
async function responses(base, stream) {
  return fetch(base+'/v1/responses', {method:'POST', headers, body:JSON.stringify({model:'fixture', input:'hello', stream})});
}

test('FC-03 interleaved tools retain independent deltas, stable indexes and exactly one done each', async t => {
  mockSSE(t, event({reasoning_content:'think'}) + event({tool_calls:[
    {index:7,id:'call_a',function:{name:'fi',arguments:'{"a":'}},
    {index:2,id:'call_b',function:{name:'sec',arguments:'{"b":'}}]}) +
    event({tool_calls:[{index:2,function:{name:'ond',arguments:'2}'}},{index:7,function:{name:'rst',arguments:'1}'}}]}) +
    event({content:'done'}) + event({tool_calls:[{index:7,function:{arguments:' '}}]}) + 'data: [DONE]\n\n');
  const base = await listen(t, createProxyServer('fixture'));
  const nonstream = await responses(base, false); assert.equal(nonstream.status, 200);
  const plain = await nonstream.json();
  const response = await responses(base, true); const events = parseEvents(await response.text());
  const output = events.at(-1).response.output;
  assert.deepEqual(events.map(e => e.sequence_number), events.map((_,i) => i));
  assert.equal(events.at(-1).type, 'response.completed');
  assert.equal(output.length, 4); assert.ok(output.every(Boolean));
  const tools = output.filter(i => i.type==='function_call');
  assert.deepEqual(tools.map(i => [i.call_id,i.name,JSON.parse(i.arguments)]), [['call_a','first',{a:1}],['call_b','second',{b:2}]]);
  assert.deepEqual(new Set(plain.output.filter(i => i.type==='function_call').map(i => i.arguments.trim())), new Set(tools.map(i => i.arguments.trim())));
  for (const [index,item] of output.entries()) {
    const added=events.filter(e=>e.type==='response.output_item.added'&&e.output_index===index);
    const done=events.filter(e=>e.type==='response.output_item.done'&&e.output_index===index);
    assert.equal(added.length,1);assert.equal(done.length,1);assert.equal(added[0].item.id,item.id);assert.deepEqual(done[0].item,item);
    if (item.type==='function_call') {
      const deltas=events.filter(e=>e.type==='response.function_call_arguments.delta'&&e.item_id===item.id);
      assert.equal(deltas.map(e=>e.delta).join(''),item.arguments);
      assert.ok(deltas.every(e=>e.output_index===index));
      assert.equal(events.filter(e=>e.type==='response.function_call_arguments.done'&&e.item_id===item.id).length,1);
    }
  }
});

for (const partial of [false,true]) for (const named of [false,true]) test(`FC-04 explicit SSE error is terminal (partial=${partial}, named=${named})`, async t => {
  const error={message:'fixture quota exhausted',type:'quota_error',code:'quota_exceeded'};
  mockSSE(t, (partial?event({content:'partial中文'}):'') + (named?'event: error\r\ndata: '+JSON.stringify(error)+'\r\n\r\n':'data: '+JSON.stringify({error})+'\n\n') + event({content:'MUST_NOT_APPEAR'}) + 'data: [DONE]\n\n');
  const base=await listen(t,createProxyServer('fixture'));
  const plain=await responses(base,false);assert.equal(plain.status,502);assert.deepEqual((await plain.json()).error,error);
  const chat=await fetch(base+'/v1/chat/completions',{method:'POST',headers,body:JSON.stringify({model:'fixture',messages:[],stream:false})});assert.equal(chat.status,502);assert.deepEqual((await chat.json()).error,error);
  const stream=await responses(base,true);const events=parseEvents(await stream.text());
  assert.equal(events.at(-1).type,'response.failed');assert.equal(events.at(-1).response.status,'failed');assert.deepEqual(events.at(-1).response.error,error);
  assert.ok(!events.some(e=>e.type==='response.completed'));
  assert.ok(!JSON.stringify(events).includes('MUST_NOT_APPEAR'));
  if(partial){assert.equal(events.at(-1).response.output[0].status,'incomplete');assert.equal(events.at(-1).response.output[0].content[0].text,'partial中文');}
});

test('FC-04 empty successful SSE remains a success',async t=>{
  mockSSE(t,'data: [DONE]\n\n');const base=await listen(t,createProxyServer('fixture'));
  assert.equal((await (await responses(base,false)).json()).status,'completed');
  assert.equal(parseEvents(await (await responses(base,true)).text()).at(-1).type,'response.completed');
});

for(const provider of ['cpa','grok']) test(`FC-05 ${provider} accepts real chunked requests and drops Connection-nominated headers`,async t=>{
  let received;
  const upstream=await listen(t,http.createServer(async(req,res)=>{let body='';for await(const b of req)body+=b;received={headers:req.headers,body};res.end('{"ok":true}');}));
  setEnv(t, provider==='cpa'?'CPA_BASE':'GROK_BASE',upstream);
  const base=await listen(t,createProxyServer('fixture'));
  const response=await new Promise((resolve,reject)=>{
    const req=http.request(base+`/v1/${provider}/proxy/v1/chat/completions`,{method:'POST',headers:{...headers,connection:'keep-alive, x-private-hop','x-private-hop':'must-not-forward','keep-alive':'timeout=2',te:'trailers',trailer:'x-trailer'}},res=>{let body='';res.on('data',b=>body+=b);res.on('end',()=>resolve({status:res.statusCode,body}));});
    req.on('error',reject);req.write('{"messages":');req.end('[],"stream":false}');
  });
  assert.equal(response.status,200);assert.deepEqual(JSON.parse(response.body),{ok:true});
  assert.equal(received.body,'{"messages":[],"stream":false}');
  for(const h of ['transfer-encoding','x-private-hop','te','trailer','keep-alive'])assert.equal(received.headers[h],undefined,h);
});

for(const provider of ['cpa','grok']) for(const phase of ['before-headers','json-before-headers','stream-body','json-body'])test(`FC-06 ${provider} cancels ${phase} and removes lifecycle listeners`,async t=>{
  let upstreamClosed,seen;
  const closed=new Promise(r=>upstreamClosed=r),started=new Promise(r=>seen=r);
  const upstream=await listen(t,http.createServer((req,res)=>{
    req.resume();res.on('close',upstreamClosed);seen();
    if(!phase.endsWith('before-headers')){res.writeHead(200,{'content-type':phase==='json-body'?'application/json':'text/event-stream'});res.write(phase==='json-body'?'{"text":"':'data: {"choices":[]}\n\n');}
  }));
  setEnv(t, provider==='cpa'?'CPA_BASE':'GROK_BASE',upstream);
  const server=createProxyServer('fixture');let response, initialFinish;
  server.on('request',(req,res)=>{response=res;initialFinish=getEventListeners(res,'finish');});
  const base=await listen(t,server);
  const request=http.request(base+`/v1/${provider}/proxy/v1/chat/completions`,{method:'POST',headers},res=>res.resume());request.on('error',()=>{});request.end(JSON.stringify({stream:!phase.startsWith('json-'),messages:[]}));
  await started;await new Promise(r=>setTimeout(r,15));request.destroy();
  await Promise.race([closed,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('upstream did not close')),1000);timer.unref();})]);
  await new Promise(r=>setTimeout(r,20));
  assert.equal(getEventListeners(response,'close').length,0);
  assert.deepEqual(getEventListeners(response,'finish'),initialFinish);
  assert.equal((await fetch(base+'/v1/models',{headers})).status,200);
});

test('FC-07 Grok HTTP streaming keeps split Chinese and emoji, stripping cross-chunk citations',async t=>{
  const text='data: '+JSON.stringify({choices:[{delta:{content:'中文😀[[1]](https://example.invalid)尾'}}]})+'\n\ndata: [DONE]\n\n';
  const bytes=Buffer.from(text);let split=bytes.indexOf(Buffer.from('中'))+1;
  const upstream=await listen(t,http.createServer((req,res)=>{req.resume();res.writeHead(200,{'content-type':'text/event-stream'});res.write(bytes.subarray(0,split));setImmediate(()=>res.end(bytes.subarray(split)));}));
  setEnv(t,'GROK_BASE',upstream);const base=await listen(t,createProxyServer('fixture'));
  for(const index of [bytes.indexOf(Buffer.from('中'))+1,bytes.indexOf(Buffer.from('😀'))+2,bytes.indexOf(Buffer.from(']]'))+2]){
    split=index;
    for(const strip of ['0','1']){
      const r=await fetch(base+'/v1/grok/proxy/v1/chat/completions',{method:'POST',headers:{...headers,'x-grok-strip-citations':strip},body:'{"stream":true}'});
      assert.equal(r.status,200);const out=await r.text();
      const actual=JSON.parse(out.split('\n')[0].slice(6)).choices[0].delta.content;
      assert.equal(actual,strip==='1'?'中文😀尾':'中文😀[[1]](https://example.invalid)尾');
    }
  }
});

test('FC-07 UTF-8 and citations survive every byte split, including URL boundary and flush',async()=>{
  const input='中文😀前[[12]](https://example.invalid)后[[2]]尾[[3]]';
  const bytes=Buffer.from(input),expected='中文😀前后尾';
  for(let split=1;split<bytes.length;split++){
    const filter=citationFilterTransform(),chunks=[];
    filter.on('data',b=>chunks.push(b));const ended=once(filter,'end');
    filter.write(bytes.subarray(0,split));filter.end(bytes.subarray(split));await ended;
    assert.equal(Buffer.concat(chunks).toString(),expected,`split ${split}`);
  }
  for(const [input,expected] of [['中文😀[[','中文😀[['],['末尾[','末尾['],['[[非引用]]','[[非引用]]'],['[[1]](unfinished','[[1]](unfinished']]){
    const filter=citationFilterTransform(),chunks=[];filter.on('data',b=>chunks.push(b));const ended=once(filter,'end');for(const b of Buffer.from(input))filter.write(Buffer.from([b]));filter.end();await ended;assert.equal(Buffer.concat(chunks).toString(),expected);
  }
});
