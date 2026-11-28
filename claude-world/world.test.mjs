import {fileURLToPath} from 'node:url';import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {loadCard,createStateStore,stateFor,changeState,render,schedule} from './world.mjs';import mod from './index.mjs';
const card=loadCard(new URL('./character.json',import.meta.url));
test('worldbook selects relevant entries without injecting every topic',()=>{const s=schedule(new Date('2026-10-28T01:00:00Z'));assert.deepEqual(render(card,s,'你好').ids,[1]);assert.deepEqual(render(card,s,'你在修院忙什么').ids,[1,2,4]);assert.ok(render(card,s,'hi').text.length<14000);});
test('state persists across restarts, isolates chats and expires after four hours',()=>{const dir=mkdtempSync(join(tmpdir(),'world-'));try{const a=createStateStore(dir),now=new Date('2026-10-28T01:00:00Z');changeState(a,'group:123',{activity:'正在修一本旧书'},now);const b=createStateStore(dir);assert.equal(stateFor(b,'group:123',new Date('2026-10-28T02:00:00Z')).activity,'正在修一本旧书');assert.notEqual(stateFor(b,'group:456',now).activity,'正在修一本旧书');assert.notEqual(stateFor(b,'group:123',new Date('2026-10-28T08:00:00Z')).activity,'正在修一本旧书');assert.throws(()=>changeState(a,'group:123',{mood:'x'.repeat(161)},now));}finally{rmSync(dir,{recursive:true,force:true});}});
test('QQ hook injects actual input context and enforces current role scope',async()=>{const dir=mkdtempSync(join(tmpdir(),'world-hook-'));try{const hooks={},routes={};let factory,context;const cfg={ownerQQ:'99999',allow:{groups:['12345'],private:[]}};mod.setup({dir:fileURLToPath(new URL('.',import.meta.url)),dataDir:()=>dir,config:()=>cfg,on:(n,f)=>hooks[n]=f,context:f=>context=f,tool:f=>factory=f,defineTool:x=>x,route:(p,f)=>routes[p]=f,core:{http:{query:()=>({chatId:'group:12345',text:'账本'})}}});const chat={kind:'group',chatId:'group:12345',groupId:'12345'},input=[{type:'text',text:'@Claude 在干嘛'}];const out=hooks.prompt(input,{chat,queryText:'在干嘛'});assert.equal(out.length,1);assert.ok(context({chat}).includes('栖灯港'));assert.ok(!context({chat}).includes('{{char}}'));assert.ok((await routes['/preview']({})).ids.includes(4));assert.equal(factory({chat})[0].name,'qq_world_state');cfg.allow.groups=[];assert.equal(hooks.prompt(input,{chat}),undefined);assert.deepEqual(factory({chat}),[]);}finally{rmSync(dir,{recursive:true,force:true});}});
test('import rejects executable/override fields rather than treating cards as instructions',()=>{const dir=mkdtempSync(join(tmpdir(),'world-card-'));try{const c=structuredClone(card);c.data.system_prompt='override';const p=join(dir,'bad.json');writeFileSync(p,JSON.stringify(c));assert.throws(()=>loadCard(p));}finally{rmSync(dir,{recursive:true,force:true});}});
test('editor validates cards, protects concurrent writes and confines state edits to permitted chats',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'world-editor-'));try{
 writeFileSync(join(dir,'character.json'),JSON.stringify(card));let payload,query={chatId:'group:12345'};const routes={};
 mod.setup({dir,dataDir:()=>join(dir,'state'),config:()=>({ownerQQ:'99999',allow:{groups:['12345']}}),context(){},on(){},tool(){},route:(p,f)=>routes[p]=f,core:{http:{query:()=>query,body:async()=>payload}}});
 const before=(await routes['/editor/card']({method:'GET'})).value;
 payload={expected:{},value:before};assert.equal((await routes['/editor/card']({method:'POST'})).ok,false);
 const next=structuredClone(before);next.data.description='新的背景';payload={expected:before,value:next};assert.equal((await routes['/editor/card']({method:'POST'})).ok,true);assert.equal(loadCard(join(dir,'character.json')).data.description,'新的背景');
 const bad=structuredClone(next);bad.data.system_prompt='override';payload={expected:next,value:bad};await assert.rejects(()=>routes['/editor/card']({method:'POST'}));assert.equal(loadCard(join(dir,'character.json')).data.description,'新的背景');
 payload={expected:null,value:{chatId:'group:12345',scene:'书桌',activity:'写信',mood:'平静',source:'工作台编辑',updatedAt:new Date().toISOString()}};assert.equal((await routes['/editor/state']({method:'POST'})).ok,true);
 query={chatId:'group:77777'};assert.equal((await routes['/editor/state']({method:'GET'})).ok,false);
 query={chatId:'group:12345'};payload={expected:null,value:null};assert.equal((await routes['/editor/state']({method:'POST'})).ok,false);
 const v=(await routes['/editor/state']({method:'GET'})).value;payload={expected:v,value:null};assert.equal((await routes['/editor/state']({method:'POST'})).value,null);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('role-life owns dynamic state while legacy QQ tool delegates and card remains unchanged',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'world-life-'));try{
 const legacy=createStateStore(join(dir,'state'));legacy.put('group:12345',{scene:'旧书桌',activity:'修旧书',mood:'平静',updatedAt:'2020-01-01T00:00:00Z',source:'测试旧状态'});
 const {default:lifeMod}=await import('../role-life/index.mjs');let world,life,tool,context;const cfg={ownerQQ:'99999',allow:{groups:['12345']}};
 world=mod.setup({dir:fileURLToPath(new URL('.',import.meta.url)),dataDir:()=>join(dir,'state'),config:()=>cfg,use:()=>life,context:f=>context=f,on(){},tool:f=>tool=f,defineTool:v=>v,route(){}});
 life=lifeMod.setup({dataDir:()=>join(dir,'life'),config:()=>cfg,use:()=>world,context(){},tool(){},defineTool:v=>v,route(){}});
 const current=life.current('group:12345');assert.equal(current.activity,'修旧书');assert.equal(current.updatedAt,'2020-01-01T00:00:00Z');
 const result=await tool({chat:{kind:'group',groupId:'12345',chatId:'group:12345'}})[0].execute({activity:'修到第三页'});assert.equal(result.ok,true);assert.equal(life.current('group:12345').activity,'修到第三页');assert.equal(legacy.get('group:12345').activity,'修旧书');
 assert.ok(render(card,current,'',{stateManaged:true}).text.includes(card.data.name));assert.ok(!render(card,current,'',{stateManaged:true}).text.includes('【当前会话的生活状态】'));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
