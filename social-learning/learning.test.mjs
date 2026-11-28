import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {createLearningStore,validateNote,recall,renderNotes,candidates,imageKeys} from './learning.mjs';import mod from './index.mjs';
const allowed=id=>id==='group:12345'||id==='private:99999';
test('same sticker can mean different things by chat; disabled and private notes cannot leak',()=>{const base={id:'1',enabled:true,kind:'meaning',scope:'chat',chatId:'group:12345',imageKey:'a'.repeat(32),trigger:'',quote:'',explanation:'调侃，不是愤怒',updatedAt:'2026'};assert.equal(recall([base],{chatId:'group:54321',images:[base.imageKey]}).length,0);assert.equal(recall([base],{chatId:'group:12345',images:[base.imageKey]})[0].id,'1');assert.equal(recall([{...base,enabled:false}],{chatId:base.chatId,images:[base.imageKey]}).length,0);assert.throws(()=>validateNote({...base,scope:'character',chatId:'private:99999'},allowed));});
test('message annotations match only original message or explicit reply; standing preference stays per role store',()=>{const n={id:'x',scope:'message',chatId:'group:12345',sourceId:'m1',enabled:true,explanation:'反话',updatedAt:'now'};assert.equal(recall([n],{chatId:n.chatId,query:'一样的话',messageIds:['other']}).length,0);assert.equal(recall([n],{chatId:n.chatId,messageIds:['m1']}).length,1);assert.ok(validateNote({...n,kind:'meaning'},allowed));});
test('persistent revisions reject stale writes and deletion removes recall',()=>{const dir=mkdtempSync(join(tmpdir(),'learning-'));try{const s=createLearningStore(dir);const n=s.save({kind:'meaning',scope:'chat',chatId:'group:12345',trigger:'谢谢你啊',quote:'',explanation:'在此语境中是反话',enabled:true},1);assert.throws(()=>s.save({...n,explanation:'old'},1));const next=createLearningStore(dir);assert.equal(next.snapshot().notes[0].explanation,n.explanation);next.remove(n.id,2);assert.equal(recall(next.snapshot().notes,{chatId:'group:12345',query:'谢谢你啊'}).length,0);}finally{rmSync(dir,{recursive:true,force:true});}});
test('repeated phrases are only candidates; no automatic interpretation or preference changes',()=>{const rows=[1,2,3].map(i=>({id:String(i),chatId:'group:12345',text:'好耶',speakerId:String(i%2)}));assert.equal(candidates(rows)[0].status,'待人工解释，尚未学习');assert.equal(candidates(rows.map(r=>({...r,speakerId:'same'}))).length,0);assert.equal(candidates(rows.map(r=>({...r,text:'电话13812345678'}))).length,0);});
test('hook recalls human meaning without another model call, and traces annotation ids',async()=>{const dir=mkdtempSync(join(tmpdir(),'learning-hook-'));try{const hooks={},routes={};let ctx,payload;const api={dataDir:()=>dir,config:()=>({ownerQQ:'99999',allow:{groups:['12345']}}),on:(n,f)=>hooks[n]=f,context:f=>ctx=f,route:(p,f)=>routes[p]=f,onDispose(){},use:()=>({library:()=>({items:[]})}),core:{http:{body:async()=>payload}}};const service=mod.setup(api);hooks.message({kind:'group',chatId:'group:12345',userId:'11',messageId:'m1',text:'谢谢你啊'});payload={revision:1,note:{kind:'meaning',scope:'chat',chatId:'group:12345',trigger:'谢谢你啊',explanation:'这是熟人间反话，不是真生气',enabled:true}};assert.equal((await routes['/note']({})).ok,true);hooks.prompt([{type:'text',text:'谢谢你啊'}],{chat:{chatId:'group:12345'},queryText:'谢谢你啊',sourceMessageIds:['m1']});assert.ok(ctx({chat:{chatId:'group:12345'}}).includes('反话'));assert.equal(ctx({chat:{chatId:'group:54321'}}),'');assert.equal(service.reference('group:12345','谢谢你啊')[0].kind,'meaning');assert.equal((await routes['/bundle']()).lastRecall[0].ids.length,1);assert.deepEqual(imageKeys({raw:{message:[{type:'image',data:{file:'A'.repeat(32)+'.png'}}]}}),['a'.repeat(32)]);}finally{rmSync(dir,{recursive:true,force:true});}});
test('automatic rhythm adapts only coarse local style and requires enough recent samples',async()=>{const {rhythm}=await import('./learning.mjs');const rows=Array.from({length:8},()=>({chatId:'group:12345',text:'今天也辛苦了',at:new Date().toISOString()}));assert.equal(rhythm(rows,'group:other'),null);assert.equal(rhythm(rows.slice(0,3),'group:12345'),null);assert.equal(rhythm(rows,'group:12345').typicalCharacters,6);assert.equal(rhythm(rows.map(r=>({...r,at:'2020-01-01'})),'group:12345'),null);});
test('historical snapshot keeps original message and image evidence after newer messages and note edits',async()=>{const {referenceSnapshot}=await import('./learning.mjs');const md5='a'.repeat(32),chatId='group:12345';const row={id:'m1',chatId,speaker:'A',text:'谢谢你啊',images:[md5],replyTo:'prior',at:'2026-10-29'};const note={id:'n',kind:'meaning',scope:'chat',chatId,imageKey:md5,explanation:'调侃',enabled:true,updatedAt:'1'};const old=referenceSnapshot({revision:1,recent:[row],notes:[note]},{chatId,query:row.text,sourceMessageIds:['m1']});const current=referenceSnapshot({revision:2,recent:[{...row,id:'new',images:['b'.repeat(32)],text:'新消息'}],notes:[{...note,explanation:'自嘲',updatedAt:'2'}]},{chatId,query:row.text,sourceMessageIds:['m1'],historical:old});assert.deepEqual(current.images,[md5]);assert.deepEqual(current.messageIds,['m1','prior']);assert.equal(current.sources[0].text,'谢谢你啊');assert.equal(current.notes[0].explanation,'自嘲');assert.equal(old.notes[0].explanation,'调侃');});

test('failed note mutations preserve committed revision, cold reads and retry ownership',async t=>{
 const {mkdirSync}=await import('node:fs');
 const dir=mkdtempSync(join(tmpdir(),'learning-io-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const store=createLearningStore(dir);
 const note=store.save({kind:'meaning',explanation:'original'},1);
 const before=store.snapshot();
 const fault=join(dir,'learning.json.tmp');
 mkdirSync(fault);
 for(const operation of [()=>store.save({kind:'meaning'},2),()=>store.save({...note,explanation:'lost'},2),()=>store.remove(note.id,2)]){
   assert.throws(operation,{code:'EISDIR'});
   assert.deepEqual(store.snapshot(),before);
   assert.deepEqual(createLearningStore(dir).snapshot(),before);
 }
 rmSync(fault,{recursive:true});
 store.remove(note.id,2);
 assert.equal(createLearningStore(dir).snapshot().notes.length,0);
});
test('delayed record write reports I/O failure, keeps pending evidence and permits flush',async t=>{
 const {mkdirSync}=await import('node:fs');
 const dir=mkdtempSync(join(tmpdir(),'learning-flush-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const failure=Promise.withResolvers();
 const store=createLearningStore(dir,{onWriteError:failure.resolve});
 t.after(()=>store.close());
 mkdirSync(join(dir,'learning.json.tmp'));
 store.record({messageId:'m',chatId:'group:test',text:'fixture'});
 const host=setTimeout(()=>failure.reject(Error('no failure reported')),3000);
 t.after(()=>clearTimeout(host));
 assert.equal((await failure.promise).code,'EISDIR');
 rmSync(join(dir,'learning.json.tmp'),{recursive:true});
 store.flush();
 assert.equal(createLearningStore(dir).snapshot().recent[0].id,'m');
});
