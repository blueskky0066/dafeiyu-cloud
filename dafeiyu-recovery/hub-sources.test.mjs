import test from 'node:test';import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm} from 'node:fs/promises';import * as fs from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';import {randomUUID} from 'node:crypto';import {AsyncLocalStorage} from 'node:async_hooks';
import learning from '../social-learning/index.mjs';
import {createDeliveryStore,trackedSend} from '../runtime-quality/delivery-store.mjs';
import {measureContext} from '../runtime-quality/context-budget.mjs';
for(const kind of ['private','group'])test(`RA-04 real hub ${kind} flow gives learning exact source and image references`,async t=>{
 const dir=await mkdtemp(join(tmpdir(),'hub-source-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 // The installer fixture points this at its actual installed hub.js.
 const file=process.env.HUB_SOURCE_FILE||new URL('../plugins/aurabot-src/hub.js',import.meta.url);
 const source=(await readFile(file,'utf8')).replace(/^import .*\n/gm,'').replace(/^export /gm,'');
 const deps={randomUUID,AsyncLocalStorage,...Object.fromEntries(['appendFileSync','mkdirSync','readFileSync','existsSync','readdirSync','unlinkSync'].map(k=>[k,fs[k]])),join,homedir:()=>dir,dataDir:n=>join(dir,n),readJson:()=>({chats:{}}),writeJson:()=>{},parseMessageEvent:v=>v,parseReply:()=>[],bubbleDelay:()=>0,wantsVoice:()=>false,decideGroupReply:()=>({reply:true,mode:'must',reason:'fixture'}),policyFor:()=>({interjectChance:0,activeWindowSec:60,interests:[]}),topicRelevance:()=>0,checkAllowed:()=>({allowed:true}),levelFor:()=>'chat',presetFor:()=>'chat',isOwner:()=>false,fetchImage:()=>{throw Error('network forbidden');},segmentBytes:()=>{throw Error('network forbidden');},toMono16k:()=>{},mimeOf:()=>'',redact:x=>x,defaultModel:()=>null};
 Object.assign(deps,{createDeliveryStore,trackedSend,measureContext});
 const create=new Function(...Object.keys(deps),source+'\nreturn createHub;')(...Object.values(deps));
 const hooks={},routes={};let context,dispose,resolve,reject;const reached=new Promise((r,j)=>{resolve=r;reject=j;});
 const config={botQQ:'88888',ownerQQ:'12345',allow:{groups:['12345'],private:['12345']},enabled:true,dryRun:true,voice:{asr:false},stickers:{collect:false},group:{overrides:{}},merge:{enabled:false}};
 learning.setup({dataDir:n=>join(dir,n),config:()=>config,on:(k,fn)=>hooks[k]=fn,route:(k,fn)=>routes[k]=fn,context:fn=>context=fn,onDispose:fn=>dispose=fn,use:()=>null,core:{http:{body:async req=>req.payload}}});t.after(()=>dispose());
 const chatId=kind+':12345',image='a'.repeat(32);
 const hub=create({dsh:{},getConfig:()=>config,log:{debug(){},info(){},warn(){},error(){}},onebot:{call:async()=>({group_name:'fixture'})},stickers:{},hooks:{message:msg=>{hooks.message(msg);},prompt:async(content,info)=>{
  try{
   hooks.message({chatId,messageId:'future',userId:'12345',text:'future-only',raw:{message:[]}});
   let revision=1;
   for(const note of [{scope:'message',sourceId:'source-1',explanation:'EXACT_SOURCE_NOTE'},{scope:'chat',imageKey:image,explanation:'EXACT_IMAGE_NOTE'},{scope:'message',sourceId:'future',explanation:'DO_NOT_RECALL_FUTURE'}]){
    const r=await routes['/note']({payload:{revision:revision++,note:{kind:'meaning',chatId,quote:'fixture',enabled:true,...note}}});assert.equal(r.ok,true,r.message);
   }
   hooks.prompt(content,info);const text=context({chat:{kind,chatId}});
   assert.ok(info.sourceMessageIds.includes('source-1'));if(kind==='private')assert.ok(info.sourceMessageIds.includes('source-0'));
   assert.match(text,/EXACT_SOURCE_NOTE/);assert.match(text,/EXACT_IMAGE_NOTE/);assert.doesNotMatch(text,/DO_NOT_RECALL_FUTURE/);resolve();
  }catch(e){reject(e);}
  return null; // Stop before any real agent/model/send is accessed.
 }}});
 await hub.onMessage({self_id:'88888',kind,groupId:kind==='group'?'12345':'',chatId,userId:'12345',nickname:'fixture',messageId:'source-1',replyId:'source-0',text:'fixture',message:[{type:'image',data:{md5:image}}],mentioned:true,stickers:[],images:[],records:[],forwards:[]});
 await reached;
});
