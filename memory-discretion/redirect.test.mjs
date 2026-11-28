import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {createRetrieval,textKey} from './retrieval.mjs';
const vector=n=>Array.from({length:512},(_,i)=>i===n?1:0),items=[{id:'fact',text:'fixture memory'}];
async function listen(t,server){server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));return 'http://127.0.0.1:'+server.address().port;}
function make(endpoint,cache){let saved,ranks=0;const options={config:()=>({ext:{'memory-retrieval':{enabled:true,endpoint}}}),readCache:()=>cache||null,writeCache:value=>saved=structuredClone(value),rank:async()=>{ranks++;return '[{"index":0,"score":0.95}]';}};return {retrieval:createRetrieval(options),options,get saved(){return saved;},get ranks(){return ranks;}};}
for(const status of [307,308])for(const mode of ['warm','query'])test(`PB-03 ${status} cannot forward memory/query POST or poison cache (${mode})`,async t=>{
 let targetRequests=0,redirecting=mode==='warm',originRequests=0;
 const target=await listen(t,http.createServer(async(req,res)=>{targetRequests++;req.resume();res.end('{}');}));
 const origin=await listen(t,http.createServer(async(req,res)=>{originRequests++;let raw='';for await(const b of req)raw+=b;if(redirecting){res.writeHead(status,{location:target.replace('127.0.0.1','localhost')});res.end();return;}res.setHeader('content-type','application/json');res.end(JSON.stringify({data:JSON.parse(raw).input.map(()=>({embedding:vector(0)}))}));}));
 const f=make(origin);
 if(mode==='query')await f.retrieval.warm(items);
 const before=f.saved;redirecting=true;
 await assert.rejects(mode==='warm'?f.retrieval.warm(items):f.retrieval.retrieve('fixture query',items,[]),/fetch failed|redirect/i);
 assert.equal(targetRequests,0);assert.equal(f.ranks,0);assert.deepEqual(f.saved,before);
 redirecting=false;await f.retrieval.warm(items);assert.equal(f.saved.schema,3);assert.deepEqual(f.saved.vectors[textKey(items[0].text)],vector(0));assert.equal((await f.retrieval.retrieve('fixture query',items,[]))[0].it.id,'fact');assert.equal(targetRequests,0);assert.ok(originRequests>=3);
});
test('PB-03 redirects on the same origin are also rejected before forwarding the body',async t=>{
 let destinationCalls=0;const origin=await listen(t,http.createServer((req,res)=>{req.resume();if(req.url==='/embeddings'){res.writeHead(307,{location:'/moved'});res.end();}else{destinationCalls++;res.end('{}');}}));
 const f=make(origin+'/embeddings');await assert.rejects(f.retrieval.warm(items),/fetch failed|redirect/i);assert.equal(destinationCalls,0);assert.equal(f.saved,undefined);
});
test('PB-03 potentially redirected schema2 vectors are rebuilt, and validated schema3 survives restart',async t=>{
 let documents=0,queries=0;const origin=await listen(t,http.createServer(async(req,res)=>{let raw='';for await(const c of req)raw+=c;const input=JSON.parse(raw).input;if(input.includes('fixture memory'))documents++;else queries++;res.setHeader('content-type','application/json');res.end(JSON.stringify({data:input.map(()=>({embedding:vector(0)}))}));}));
 const unsafe={schema:2,identity:origin+'|BAAI/bge-small-zh-v1.5',vectors:{[textKey('fixture memory')]:vector(1)}},f=make(origin,unsafe);
 assert.deepEqual(await f.retrieval.retrieve('fixture query',items,[]),[]);await f.retrieval.warm(items);assert.equal(documents,1);assert.equal(f.saved.schema,3);assert.equal((await f.retrieval.retrieve('fixture query',items,[]))[0].it.id,'fact');
 const restarted=make(origin,f.saved);await restarted.retrieval.warm(items);assert.equal(documents,1);assert.equal((await restarted.retrieval.retrieve('fixture query',items,[]))[0].it.id,'fact');assert.equal(queries,3);
});
test('PB-03 a normal local service still builds and reuses the cache',async t=>{
 let calls=0;const endpoint=await listen(t,http.createServer(async(req,res)=>{let raw='';for await(const c of req)raw+=c;calls++;res.setHeader('content-type','application/json');res.end(JSON.stringify({data:JSON.parse(raw).input.map(()=>({embedding:vector(0)}))}));}));
 const f=make(endpoint);await f.retrieval.warm(items);await f.retrieval.warm(items);assert.equal(calls,1);assert.equal((await f.retrieval.retrieve('fixture query',items,[]))[0].it.id,'fact');assert.equal(calls,2);
});
