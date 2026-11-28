import '../scripts/test-network-guard.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import {once,EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';

const dir=await mkdtemp(join(os.tmpdir(),'wb-terminal-test-'));
const realHome=os.homedir;os.homedir=()=>dir;
process.env.WB_AUTH_FILE=join(dir,'auth.json');process.env.WB_CALLS_FILE=join(dir,'calls.jsonl');
await writeFile(process.env.WB_AUTH_FILE,JSON.stringify({accessToken:'fixture-only'}));
const {createProxyServer}=await import('./wb-proxy.mjs');os.homedir=realHome;
test.after(()=>rm(dir,{recursive:true,force:true}));
const headers={authorization:'Bearer fixture','content-type':'application/json'};
const event=value=>'data: '+JSON.stringify(value)+'\n\n';
const delta=value=>event({id:'fixture',choices:[{index:0,delta:value}]});
const finish=reason=>event({choices:[{index:0,delta:{},finish_reason:reason}]});
const modes=['responses-json','responses-stream','chat-json'];
async function fixture(t,sse){
 t.mock.method(https,'request',(url,_options,callback)=>{

  if(String(url).includes('/billing/meter/get-user-resource')){const req=new EventEmitter();req.write=()=>{};req.destroy=()=>{};req.end=()=>queueMicrotask(()=>{const r=Readable.from([JSON.stringify({code:0,data:{Response:{Data:{Accounts:[{CapacityRemain:100}]}}}})]);r.statusCode=200;callback(r);});return req;}
  assert.match(String(url),/\/v2\/chat\/completions$/);
  const req=new EventEmitter();req.write=()=>{};req.destroy=()=>{};
  req.end=()=>queueMicrotask(()=>{const bytes=Buffer.from(sse),chunks=[];for(let i=0;i<bytes.length;i+=3)chunks.push(bytes.subarray(i,i+3));const r=Readable.from(chunks);r.statusCode=200;callback(r);});return req;
 });
 const server=createProxyServer('fixture');server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));return 'http://127.0.0.1:'+server.address().port;
}
async function request(base,mode){
 const stream=mode==='responses-stream',path=mode==='chat-json'?'chat/completions':'responses';
 const r=await fetch(base+'/v1/'+path,{method:'POST',headers,body:JSON.stringify({model:'fixture',input:'hello',messages:[{role:'user',content:'hello'}],stream})});
 const raw=await r.text(),events=stream?raw.split('\n').filter(l=>l.startsWith('data: ')).map(l=>JSON.parse(l.slice(6))):null;
 return {status:r.status,raw,events,result:stream?events.at(-1).response:JSON.parse(raw)};
}
function assertFailure(out,mode,message){
 const error=out.result.error;
 assert.equal(out.status,mode==='responses-stream'?200:502);assert.match(error.message,message);
 if(out.events){assert.equal(out.events.at(-1).type,'response.failed');assert.equal(out.result.status,'failed');assert.ok(!out.events.some(e=>['response.completed','response.function_call_arguments.done'].includes(e.type)));}
}
for(const kind of ['text','tool','empty'])for(const mode of modes)test(`PR-01 EOF without generation completion fails: ${kind}/${mode}`,async t=>{
 const sse=kind==='empty'?'':delta(kind==='text'?{content:'半截中文😀'}:{tool_calls:[{index:0,id:'call_a',function:{name:'read_file',arguments:'{"path":"unfinished'}}]});
 const base=await fixture(t,sse),out=await request(base,mode);assertFailure(out,mode,/without a completion marker/);assert.equal(out.result.error.code,'upstream_incomplete_stream');
 if(mode==='responses-stream'&&kind!=='empty'){assert.equal(out.result.output[0].status,'incomplete');if(kind==='tool')assert.equal(out.result.output[0].arguments,'{"path":"unfinished');else assert.equal(out.result.output[0].content[0].text,'半截中文😀');}
});
for(const marker of ['finish-only','done-only','both'])for(const kind of ['text','tool'])test(`PR-01 confirmed completion stays successful: ${marker}/${kind}`,async t=>{
 const sse=delta(kind==='text'?{content:'完整中文😀'}:{tool_calls:[{index:0,id:'call_a',function:{name:'read_file',arguments:'{"path":"ok"}'}}]})+
  (marker==='done-only'?'':finish(kind==='tool'?'tool_calls':'stop'))+event({choices:[],usage:{prompt_tokens:2,completion_tokens:3,total_tokens:5}})+(marker==='finish-only'?'':'data: [DONE]\n\n');
 const base=await fixture(t,sse);
 for(const mode of modes){const out=await request(base,mode);assert.equal(out.status,200);assert.equal(out.result.usage.total_tokens,5);if(mode==='chat-json'){assert.equal(out.result.choices[0].finish_reason,kind==='tool'&&marker!=='done-only'?'tool_calls':'stop');}else{assert.equal(out.result.status,'completed');assert.equal(out.result.output[0].status,'completed');if(out.events&&kind==='tool')assert.equal(out.events.filter(e=>e.type==='response.function_call_arguments.done').length,1);}}
});
test('PR-01 usage-only tail does not turn unconfirmed partial output into success',async t=>{
 const base=await fixture(t,delta({content:'partial'})+event({choices:[],usage:{total_tokens:5}}));
 for(const mode of modes)assertFailure(await request(base,mode),mode,/without a completion marker/);
});
test('PR-01 an explicit finish in the final unframed SSE record is accepted',async t=>{
 const base=await fixture(t,delta({content:'complete'})+finish('stop').trimEnd());
 for(const mode of modes){const out=await request(base,mode);assert.equal(out.status,200);if(out.events)assert.equal(out.events.at(-1).type,'response.completed');}
});
for(const payload of ['fixture quota exceeded','','第一行\ndata: 第二行','"fixture JSON string error"'])for(const partial of [false,true])test(`PR-03 named error is terminal, including non-JSON data: ${JSON.stringify(payload)}/partial=${partial}`,async t=>{
 const sse=(partial?delta({content:'部分中文😀'}):'')+'event: error\r\ndata: '+payload.replaceAll('\n','\r\n')+'\r\n\r\n'+finish('stop')+delta({content:'MUST_NOT_APPEAR'})+'data: [DONE]\n\n';
 const base=await fixture(t,sse);
 for(const mode of modes){const out=await request(base,mode);assertFailure(out,mode,payload===''?/upstream stream failed/:payload.includes('第一行')?/第一行\n第二行/:/fixture/);assert.ok(!out.raw.includes('MUST_NOT_APPEAR'));if(mode==='responses-stream'&&partial)assert.equal(out.result.output[0].status,'incomplete');}
});
test('PR-03 named error after a finish frame still prevents successful completion',async t=>{
 const base=await fixture(t,delta({content:'partial'})+finish('stop')+'event: error\ndata: late error\n\ndata: [DONE]\n\n');
 for(const mode of modes)assertFailure(await request(base,mode),mode,/late error/);
});
