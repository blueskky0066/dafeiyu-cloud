import '../scripts/test-network-guard.mjs';
import test from 'node:test';import assert from 'node:assert/strict';
import http from 'node:http';import https from 'node:https';import os from 'node:os';
import{mkdtemp,mkdir,writeFile,rm}from'node:fs/promises';import{join}from'node:path';import{once,EventEmitter}from'node:events';import{Readable}from'node:stream';
const dir=await mkdtemp(join(os.tmpdir(),'wb-credit-failure-'));await mkdir(join(dir,'.wb-proxy'));await writeFile(join(dir,'.wb-proxy/auth.json'),JSON.stringify({accessToken:'synthetic-only'}));
const home=os.homedir;os.homedir=()=>dir;process.env.WB_AUTH_FILE=join(dir,'.wb-proxy/auth.json');process.env.WB_CALLS_FILE=join(dir,'calls.jsonl');
const{classifyFailure,createProxyServer}=await import('./wb-proxy.mjs');os.homedir=home;test.after(()=>rm(dir,{recursive:true,force:true}));
for(const[status,body,want]of[
 [429,'{"error":{"data":{"msg":"Credits exhausted. Please purchase more credits"}}}','quota'],
 [429,'CREDIT IS EXHAUSTED','quota'],
 [429,'The output is exhausted','rate_limit'],
 [403,'Your credits are exhausted','quota'],
 [429,'exhausted all credits','quota'],
 [429,'Too many requests per minute','rate_limit'],
 [429,'Rate limit exceeded','rate_limit'],
 [400,'rate_limit_exceeded','rate_limit'],
 [429,'Credits exhausted; rate limit exceeded','quota'],
 [403,'Forbidden','permission'],
 [402,'Payment required','quota'],
 [400,'Maximum context length exceeded','other'],
 [400,'insufficient credits','quota'],
 [429,'额度耗尽','quota'],
 [401,'Authentication expired','auth'],
 [403,'11158 not allowed for user type','permission'],
 [429,'11128 unapproved channel','channel'],
 [400,'14017 trial version is not yet activated','trial'],
])test(`account failure ${status} ${want}: ${body.slice(0,42)}`,()=>assert.equal(classifyFailure(status,body),want));
test('explicit exhausted credits stay unavailable after minute cooldown despite positive billing metadata; ordinary 429 recovers',async t=>{
 let clock=Date.now(),failure='rate',inferences=0;
 t.mock.method(Date,'now',()=>clock);
 t.mock.method(https,'request',(url,_opts,callback)=>{const req=new EventEmitter();req.write=()=>{};req.destroy=()=>{};req.end=()=>queueMicrotask(()=>{
  const isModel=String(url).includes('/v2/chat/');let status=200,body;
  if(!isModel)body=JSON.stringify({code:0,data:{Response:{Data:{Accounts:[{CapacityRemain:100}]}}}});
  else{inferences++;status=429;body=JSON.stringify({error:{data:{msg:failure==='quota'?'Credits exhausted. Please purchase more credits':'Too many requests per minute'}}});}
  const r=Readable.from([Buffer.from(body)]);r.statusCode=status;callback(r);
 });return req;});
 const server=createProxyServer('fixture');server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));
 const base='http://127.0.0.1:'+server.address().port,headers={authorization:'Bearer fixture','content-type':'application/json'};
 const accounts=async()=>{const r=await fetch(base+'/v1/accounts',{headers});assert.equal(r.status,200);return(await r.json()).data[0];};
 const run=async()=>{const r=await fetch(base+'/v1/chat/completions',{method:'POST',headers,body:JSON.stringify({model:'synthetic',messages:[{role:'user',content:'synthetic'}],stream:false})});assert.equal(r.status,502);await r.text();};
 await run();assert.equal((await accounts()).last_error,'429 rate_limit');clock+=61000;assert.equal((await accounts()).healthy,true);
 failure='quota';await run();let a=await accounts();assert.equal(a.last_error,'429 quota');assert.equal(a.healthy,false);assert.ok(a.exhausted_s>0);assert.equal(a.credits,100,'billing balance cannot override an explicit exhaustion hold');clock+=61000;
 a=await accounts();assert.equal(a.healthy,false);assert.ok(a.exhausted_s>0);const before=inferences;await run();assert.equal(inferences,before,'do not hammer an explicitly exhausted account after only one minute');
});
