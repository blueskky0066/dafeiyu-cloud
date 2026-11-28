import '../scripts/test-network-guard.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';import https from 'node:https';import os from 'node:os';
import {once,EventEmitter,getEventListeners} from 'node:events';
import {Readable,PassThrough} from 'node:stream';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';import {join} from 'node:path';
const dir=await mkdtemp(join(os.tmpdir(),'wb-reaudit-test-'));
await mkdir(join(dir,'.wb-proxy'));
for(const name of ['auth.json','auth-other.json'])await writeFile(join(dir,'.wb-proxy',name),JSON.stringify({accessToken:'fixture-only-'+name}));
const realHome=os.homedir;os.homedir=()=>dir;
process.env.WB_AUTH_FILE=join(dir,'.wb-proxy/auth.json');process.env.WB_CALLS_FILE=join(dir,'calls.jsonl');
const {createProxyServer,httpsRequest,grokCitationFilterTransform}=await import('./wb-proxy.mjs');os.homedir=realHome;
test.after(()=>rm(dir,{recursive:true,force:true}));
const headers={authorization:'Bearer fixture','content-type':'application/json'};
const ev=value=>'data: '+JSON.stringify(value)+'\n\n';
const delta=value=>ev({id:'fixture',object:'chat.completion.chunk',choices:[{index:0,delta:value}]});
const events=raw=>raw.split('\n').filter(l=>l.startsWith('data: ')).map(l=>l.slice(6)).filter(l=>l!=='[DONE]').map(JSON.parse);
async function listen(t,server){server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));return 'http://127.0.0.1:'+server.address().port;}
function setEnv(t,k,value){const old=process.env[k];process.env[k]=value;t.after(()=>old===undefined?delete process.env[k]:process.env[k]=old);}
function mockSSE(t,text){t.mock.method(https,'request',(url,opts,callback)=>{const req=new EventEmitter();req.write=()=>{};req.destroy=()=>{};req.end=()=>queueMicrotask(()=>{const r=Readable.from([Buffer.from(String(url).includes('/v2/chat/')?text:'{}')]);r.statusCode=200;callback(r);});return req;});}

for(const reason of ['length','content_filter'])for(const kind of ['text','tool'])test(`RA-02 ${reason} ${kind} stays incomplete in both Responses modes`,async t=>{
 const fragment=kind==='text'?'部分中文😀':{tool_calls:[{index:0,id:'call_a',function:{name:'read_file',arguments:'{"path":"unfinished'}}]};
 mockSSE(t,delta(kind==='text'?{content:fragment}:fragment)+ev({choices:[{index:0,delta:{},finish_reason:reason}]})+'data: [DONE]\n\n');
 const base=await listen(t,createProxyServer('fixture'));
 for(const stream of [false,true]){
  const r=await fetch(base+'/v1/responses',{method:'POST',headers,body:JSON.stringify({model:'fixture',input:'hello',stream})});assert.equal(r.status,200);
  const raw=await r.text(),parsed=stream?events(raw):null,response=stream?parsed.at(-1).response:JSON.parse(raw);
  assert.equal(response.status,'incomplete');assert.equal(response.incomplete_details.reason,reason==='length'?'max_output_tokens':'content_filter');assert.equal(response.output[0].status,'incomplete');
  assert.equal(kind==='text'?response.output[0].content[0].text:response.output[0].arguments,kind==='text'?fragment:'{"path":"unfinished');
  if(stream){assert.equal(parsed.at(-1).type,'response.incomplete');assert.ok(!parsed.some(e=>e.type==='response.completed'||e.type==='response.function_call_arguments.done'));}
 }
});

test('RA-01 real Grok HTTP strips only content; tools and protocol metadata survive byte and event splits',async t=>{
 const args=JSON.stringify({matrix:[[1]],quote:'[[2]]'}),call={index:0,id:'call_[[3]]',type:'function',function:{name:'matrix',arguments:args}};
 const chunks=[delta({content:'中文😀[[1'}),delta({tool_calls:[call]}),delta({content:']](https://example.invalid)尾['}),ev({id:'finish_[[9]]',choices:[{index:0,delta:{},finish_reason:'tool_calls'}]}),'data: [DONE]\n\n'];
 const bytes=Buffer.from(chunks.join(''));let split=bytes.indexOf(Buffer.from('😀'))+1;
 const upstream=await listen(t,http.createServer(async(req,res)=>{let b='';for await(const c of req)b+=c;const stream=JSON.parse(b).stream;res.writeHead(200,{'content-type':stream?'text/event-stream':'application/json'});if(!stream){res.end(JSON.stringify({choices:[{message:{content:'中文😀[[1]](https://example.invalid)尾[',tool_calls:[call]}}]}));return;}res.write(bytes.subarray(0,split));setImmediate(()=>res.end(bytes.subarray(split)));}));
 setEnv(t,'GROK_BASE',upstream);const base=await listen(t,createProxyServer('fixture'));
 for(const stream of [false,true]){
  const r=await fetch(base+'/v1/grok/proxy/v1/chat/completions',{method:'POST',headers:{...headers,'x-grok-strip-citations':'1'},body:JSON.stringify({stream})});const raw=await r.text();assert.equal(r.status,200);
  const rows=stream?events(raw):[JSON.parse(raw)];
  const content=rows.flatMap(e=>e.choices||[]).map(c=>(stream?c.delta:c.message)?.content||'').join('');
  assert.equal(content,'中文😀尾[');
  const actual=rows.flatMap(e=>e.choices||[]).flatMap(c=>(stream?c.delta:c.message)?.tool_calls||[])[0];assert.deepEqual(actual,call);assert.deepEqual(JSON.parse(actual.function.arguments),{matrix:[[1]],quote:'[[2]]'});
  if(stream)assert.ok(rows.some(r=>r.id==='finish_[[9]]'));
 }
 // The same SSE input is tested at every single network-byte boundary.
 for(let split=1;split<bytes.length;split++){
  const filter=grokCitationFilterTransform(),out=[];filter.on('data',b=>out.push(b));const ended=once(filter,'end');filter.write(bytes.subarray(0,split));filter.end(bytes.subarray(split));await ended;
  const rows=events(Buffer.concat(out).toString());assert.equal(rows.flatMap(e=>e.choices||[]).map(c=>c.delta?.content||'').join(''),'中文😀尾[');assert.deepEqual(rows.flatMap(e=>e.choices||[]).flatMap(c=>c.delta?.tool_calls||[])[0],call);
 }
});

test('RA-01 independent choices, CRLF/multiline events, EOF and DONE flush correctly',async()=>{
 const raw='event: message\r\nid: [[8]]\r\ndata: '+JSON.stringify({choices:[{index:0,delta:{content:'甲[[1]]'}},{index:1,delta:{content:'乙['}}]}).replace(',"delta"',',\n'+'data: "delta"')+'\r\n\r\n'+ev({choices:[{index:0,delta:{content:'(url)丙'}},{index:1,delta:{content:'[2]]丁'}}]})+'data: [DONE]\n\n';
 const filter=grokCitationFilterTransform(),out=[];filter.on('data',b=>out.push(b));const ended=once(filter,'end');for(const b of Buffer.from(raw))filter.write(Buffer.from([b]));filter.end();await ended;
 const text=Buffer.concat(out).toString();assert.match(text,/id: \[\[8\]\]/);const rows=events(text);for(const [index,want]of [[0,'甲丙'],[1,'乙丁']])assert.equal(rows.flatMap(r=>r.choices||[]).filter(c=>c.index===index).map(c=>c.delta.content||'').join(''),want);
 const eof=grokCitationFilterTransform(),parts=[];eof.on('data',b=>parts.push(b));const end=once(eof,'end');eof.end(delta({content:'末尾[[3]]'}));await end;assert.equal(events(Buffer.concat(parts).toString()).map(r=>r.choices[0].delta.content).join(''),'末尾');
});

for(const endpoint of ['responses','chat/completions'])for(const stream of [true,false])for(const phase of ['headers','body'])test(`RA-03 cancel ${endpoint} stream=${stream} during ${phase}; no retry or leaked listeners`,async t=>{
 let seen,closed,count=0,doh=0,body;
 const started=new Promise(r=>seen=r),canceled=new Promise(r=>closed=r);
 t.mock.method(https,'request',(url,opts,callback)=>{
  const req=new EventEmitter();req.write=()=>{};
  const inference=String(url).includes('/v2/chat/');let timer;
  req.destroy=error=>{clearTimeout(timer);closed();queueMicrotask(()=>req.emit('error',error));};
  req.end=()=>{
   if(!inference){queueMicrotask(()=>{const r=Readable.from([Buffer.from('{}')]);r.statusCode=200;callback(r);});return;}
   count++;seen();
   if(phase==='headers'){timer=setTimeout(()=>{throw Error('canceled request reached headers');},500);return;}
   body=new PassThrough();body.statusCode=200;callback(body);body.write(Buffer.from(delta({content:'partial'})));
  };return req;
 });
 const realFetch=globalThis.fetch;t.mock.method(globalThis,'fetch',(url,...args)=>{if(new URL(url).hostname!=='127.0.0.1'){doh++;throw Error('network fallback after cancel');}return realFetch(url,...args);});
 const server=createProxyServer('fixture');let response;
 server.on('request',(_req,res)=>response=res);const base=await listen(t,server);
 const req=http.request(base+'/v1/'+endpoint,{method:'POST',headers},r=>r.resume());req.on('error',()=>{});req.end(JSON.stringify({model:'fixture',input:'hello',messages:[{role:'user',content:'hello'}],stream}));
 await started;await new Promise(r=>setTimeout(r,15));req.destroy();await Promise.race([canceled,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('upstream not canceled')),1000);timer.unref();})]);await new Promise(r=>setTimeout(r,20));
 assert.equal(count,1);assert.equal(doh,0);if(body)assert.ok(body.destroyed);assert.equal(getEventListeners(response,'close').length,0);assert.ok(getEventListeners(response,'finish').every(fn=>fn.name!=='cleanup'));
});

test('RA-03 timeout aborts upstream without retry; pre-aborted HTTPS never starts',async t=>{
 const realTimeout=setTimeout;t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>realTimeout(fn,ms===180000?40:ms,...args));
 let count=0;
 t.mock.method(https,'request',(url,opts,callback)=>{const req=new EventEmitter();req.write=()=>{};req.destroy=error=>queueMicrotask(()=>req.emit('error',error));req.end=()=>{if(String(url).includes('/v2/chat/'))count++;else{const r=Readable.from([Buffer.from('{}')]);r.statusCode=200;callback(r);}};return req;});
 const base=await listen(t,createProxyServer('fixture'));
 const r=await fetch(base+'/v1/responses',{method:'POST',headers,body:'{"input":"hello"}'});assert.equal(r.status,504);await r.text();assert.equal(count,1);
 const controller=new AbortController();controller.abort();await assert.rejects(httpsRequest('https://fixture.invalid',{signal:controller.signal}),{name:'AbortError'});assert.equal(count,1);
});

test('RA-03 HTTPS abort listener is removed after a normal response body ends',async t=>{
 t.mock.method(https,'request',(_url,_opts,callback)=>{const req=new EventEmitter();req.end=()=>queueMicrotask(()=>{const r=Readable.from([Buffer.from('ok')]);r.statusCode=200;callback(r);});return req;});
 const controller=new AbortController(),r=await httpsRequest('https://fixture.invalid',{signal:controller.signal});let text='';for await(const b of r)text+=b;assert.equal(text,'ok');assert.equal(getEventListeners(controller.signal,'abort').length,0);
});
