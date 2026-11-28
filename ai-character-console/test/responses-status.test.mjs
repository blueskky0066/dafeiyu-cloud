import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../server.mjs';

const response=(text,extra={})=>({object:'response',status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}],...extra});
for(const [label,bad,reason] of [
 ['failed',response('失败片段',{status:'failed',error:{code:'server_error',message:'fixture explicit failure'}}),/fixture explicit failure/],
 ['incomplete',response('截断片段',{status:'incomplete',incomplete_details:{reason:'max_output_tokens'}}),/未完成.*max_output_tokens/],
 ['cancelled',response('取消片段',{status:'cancelled'}),/cancelled/],
 ['in_progress',response('尚在生成',{status:'in_progress'}),/in_progress/],
 ['queued',response('还在排队',{status:'queued'}),/queued/],
 ['error despite completed',response('错误片段',{error:{message:'fixture contradictory error'}}),/fixture contradictory error/],
 ['legacy error without status',response('错误片段',{status:undefined,error:'fixture legacy error'}),/fixture legacy error/],
])test(`PR-02 real sandbox rejects ${label}, preserves history, and can retry`,async t=>{
 const dir=await mkdtemp(join(tmpdir(),'console-responses-status-'));t.after(()=>rm(dir,{recursive:true,force:true}));let reply=response('正常开场');const requests=[];
 const upstream=http.createServer(async(req,res)=>{let b='';for await(const c of req)b+=c;requests.push(JSON.parse(b));res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(reply));});
 upstream.listen(0,'127.0.0.1');await once(upstream,'listening');t.after(()=>new Promise(r=>{upstream.closeAllConnections();upstream.close(r);}));
 const app=createApp({dataDir:dir,password:'fixture-password-only',startMonitor:false,dsh:{state:async()=>({status:'offline',source:'unavailable'})}});
 app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());const base='http://127.0.0.1:'+app.server.address().port;let cookie='',csrf='';
 async function req(path,method='GET',data){const r=await fetch(base+'/api'+path,{method,headers:{'content-type':'application/json',cookie,'x-csrf-token':csrf},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,j:await r.json()};}
 const login=await fetch(base+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:'fixture-password-only'})});cookie=login.headers.get('set-cookie').split(';')[0];csrf=(await login.json()).csrf;
 assert.equal((await req('/characters/grok','PATCH',{version:1,config:{model:'fixture',baseUrl:'http://127.0.0.1:'+upstream.address().port+'/v1',protocol:'responses'}})).status,200);
 const send=text=>req('/characters/grok/sandbox','POST',{text,sessionId:'audit'}),history=()=>req('/characters/grok/sandbox?session=audit');
 const successfulTurns=()=>app.store.db.prepare("SELECT count(*) AS n FROM audit WHERE action='后台试聊完成'").get().n;
 assert.equal((await send('正常第一轮')).status,200);const before=(await history()).j.messages;assert.equal(successfulTurns(),1);
 reply=bad;const failed=await send('不应保存的失败输入');assert.equal(failed.status,502);assert.match(JSON.stringify(failed.j),reason);assert.equal(failed.j.message,undefined);assert.deepEqual((await history()).j.messages,before);assert.equal(successfulTurns(),1);
 reply=response('重试正常');assert.equal((await send('现在重试')).status,200);assert.equal((await history()).j.messages.length,4);assert.ok(!JSON.stringify(requests.at(-1).input).includes('不应保存的失败输入'));assert.equal(successfulTurns(),2);
 assert.equal((await req('/characters/gemini/sandbox?session=audit')).j.messages.length,0);
});
