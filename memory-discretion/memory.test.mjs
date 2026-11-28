import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {pathToFileURL} from 'node:url';import {memoryFingerprint} from '../ai-character-console/lib/memory-policy.mjs';
async function fixture(t,items,extra={}){const root=mkdtempSync(join(tmpdir(),'memory-discretion-'));t.after(()=>rmSync(root,{recursive:true,force:true}));for(const dir of ['core','features','data','modules/memory','tools'])mkdirSync(join(root,dir),{recursive:true});writeFileSync(join(root,'package.json'),'{"type":"module"}');
 writeFileSync(join(root,'core/store.js'),`import {readFileSync,writeFileSync} from 'node:fs';import {join} from 'node:path';export const dataDir=(...p)=>join(${JSON.stringify(join(root,'data'))},...p);export function readJson(p,f){try{return JSON.parse(readFileSync(p,'utf8'));}catch{return typeof f==='function'?f():f;}}export const writeJson=(p,v)=>writeFileSync(p,JSON.stringify(v));`);
 writeFileSync(join(root,'core/llm.js'),`export const calls=[];export async function askModel(dsh,input){calls.push(input);return dsh.rank ? dsh.rank(input) : '[]';}`);
 writeFileSync(join(root,'tools/tools.js'),`export const defineTool=v=>v;export const str=description=>({type:'string',description});`);
 for(const [src,dst] of [[new URL('./retrieval.mjs',import.meta.url),'features/memory-retrieval.js'],[new URL('./memory.mjs',import.meta.url),'features/memory.js'],[new URL('../ai-character-console/lib/memory-policy.mjs',import.meta.url),'features/memory-discretion.js'],[new URL('./memory-module.mjs',import.meta.url),'modules/memory/index.js']])writeFileSync(join(root,dst),readFileSync(src));
 const file=join(root,'data/memories.json');writeFileSync(file,JSON.stringify({items,profiles:{'11111':{text:'旧摘要内含不应复述的秘密',name:'测试朋友'}},styles:{self:['只告诉你的秘密不要告诉别人']},...extra}));const {createMemoryStore}=await import(pathToFileURL(join(root,'features/memory.js')).href);const config={memory:{enabled:true,recallCount:6},ownerQQ:'11111',botQQ:'99999'};const hub={speakersOf:()=>['11111'],lastTextOf:()=> '旧书秘密',prevTextOf:()=>''};const log={info(){},warn(){}};const dsh={};const store=createMemoryStore({dsh,getConfig:()=>config,hub,log});return {root,file,store,config,hub,log,dsh};}
const base={id:'ordinary',text:'测试朋友喜欢旧书',chatId:'private:11111',about:'11111',aboutName:'测试朋友',source:'auto',at:Date.now(),importance:.7};
test('actual memory context keeps shared ordinary knowledge but removes private secrets from cached profiles, search and events',async t=>{const f=await fixture(t,[base,{...base,id:'secret',text:'旧书背后的秘密只告诉你不要告诉别人'},{...base,id:'event',source:'event',text:'朋友的住址在某条街'}]);const ctx=f.store.contextFor({kind:'group',groupId:'22222',chatId:'group:22222'},'g');assert.match(ctx,/测试朋友喜欢旧书/);assert.match(ctx,/共同记忆与转述分寸/);assert.doesNotMatch(ctx,/旧书背后的秘密/);assert.doesNotMatch(ctx,/旧摘要内含/);assert.doesNotMatch(ctx,/某条街/);assert.doesNotMatch(ctx,/只告诉你的秘密不要告诉别人/);assert.equal(f.store.recall('旧书秘密',{chatId:'group:22222',about:'11111'}).some(x=>x.it.id==='secret'),false);assert.equal(f.store.recall('旧书秘密',{chatId:'private:11111',about:'11111'}).some(x=>x.it.id==='secret'),true);assert.ok(f.store.contextLog()[0].items.every(m=>m.id==='ordinary'));});
test('human correction changes subsequent recall immediately without stale profile reinjection or automatic overwrite',async t=>{const f=await fixture(t,[base]);f.store.recall('旧书',{chatId:'private:11111'});const expected=memoryFingerprint(base);assert.equal(f.store.update(base.id,{expectedFingerprint:expected,text:'测试朋友喜欢清茶',kind:'fact',privacy:{level:'ordinary',sharing:'consider'}}).ok,true);assert.equal(f.store.update(base.id,{expectedFingerprint:expected,text:'旧内容'}).ok,false);const ctx=f.store.contextFor({kind:'private',userId:'11111',chatId:'private:11111'},'p');assert.match(ctx,/清茶/);assert.doesNotMatch(ctx,/喜欢旧书/);const add=f.store.add({text:'测试朋友喜欢清茶和更多清茶',source:'auto',chatId:'group:22222',about:'11111'});assert.ok(add.unchanged);assert.equal(f.store.list().find(x=>x.id===base.id).text,'测试朋友喜欢清茶');});
test('group consolidation cannot feed another private secret into old-fact comparison',async t=>{const f=await fixture(t,[{...base,text:'测试旧书普通趣事'},{...base,id:'secret',text:'测试旧书的隐情只告诉你不要告诉别人'}]);const day=new Date(),key=`${day.getFullYear()}-${String(day.getMonth()+1).padStart(2,'0')}-${String(day.getDate()).padStart(2,'0')}`;f.hub.chatLogDays=()=>[key];f.hub.chatLogOf=()=>[1,2,3].map(i=>({chatId:'group:22222',who:'测试朋友',uid:'11111',text:'测试旧书讨论'+i}));f.hub.deleteChatLog=()=>{};await f.store.consolidate({includeToday:true});const {calls}=await import(pathToFileURL(join(f.root,'core/llm.js')).href);const extraction=calls.find(c=>c.system.includes('整理长期记忆'));assert.ok(extraction);assert.doesNotMatch(extraction.text,/测试旧书的隐情/);});
test('remember tool cannot grant itself public permission and recall tool respects audience',async t=>{const f=await fixture(t,[{...base,text:'秘密只告诉你不要告诉别人'}]);const {default:mod}=await import(pathToFileURL(join(f.root,'modules/memory/index.js')).href);let factory;mod.setup({core:{hub:f.hub,http:{query:()=>({}),body:async()=>({})}},dsh:{},config:()=>f.config,log:f.log,context(){},every(){},tool:fn=>factory=fn,route(){}});const [remember,recall]=factory({chat:{kind:'group',groupId:'22222',chatId:'group:22222',userId:'11111'}});const saved=await remember.execute({text:'朋友喜欢清茶',sensitivity:'public',sharing:'allow'});assert.ok(saved.id);const item=JSON.parse(readFileSync(f.file)).items.find(m=>m.id===saved.id);assert.equal(item.privacy.level,'ordinary');assert.equal(item.privacy.sharing,'consider');assert.doesNotMatch((await recall.execute({query:'秘密'})).message,/秘密只告诉你/);});

test('a greeting does not automatically surface unrelated feeding interactions just because it is the same person',async t=>{const f=await fixture(t,[{...base,id:'food',text:'测试朋友请角色吃白米饭',kind:'interaction'}]);f.hub.lastTextOf=()=> '醒了吗';const ctx=f.store.contextFor({kind:'private',userId:'11111',chatId:'private:11111'},'p');assert.doesNotMatch(ctx,/请角色吃白米饭/);assert.equal(f.store.recall('白米饭',{chatId:'private:11111',about:'11111'}).length,1);});

function mockEmbeddings(t){t.mock.method(globalThis,'fetch',async(u,o)=>({ok:true,json:async()=>({data:JSON.parse(o.body).input.map(()=>({embedding:Array.from({length:512},(_,i)=>i===0?1:0)}))})}));}
test('enhanced context excludes cross-chat secrets before ranker and supports paraphrases',async t=>{
 const f=await fixture(t,[{...base,id:'defense',text:'测试朋友下周要做毕业答辩',kind:'promise'},{...base,id:'secret',text:'只告诉你：旧书隐情不要告诉别人'}]);
 mockEmbeddings(t);f.config.ext={'memory-retrieval':{enabled:true,endpoint:'http://127.0.0.1:18379/embeddings'}};
 f.dsh.rank=async input=>{assert.doesNotMatch(input.text,/旧书隐情/);return '[{"index":0,"score":0.95}]'};
 await f.store.warmRetrieval();const query='明天上台有点慌';f.hub.lastTextOf=()=>query;
 await f.store.prepareRecall(query,{chatId:'group:22222',about:['11111']});
 assert.match(f.store.contextFor({kind:'group',groupId:'22222',chatId:'group:22222'},'s'),/毕业答辩/);
 f.store.update('defense',{text:'测试朋友已经结束论文答辩'});
 assert.doesNotMatch(f.store.contextFor({kind:'group',groupId:'22222',chatId:'group:22222'},'s'),/下周要做/);
});
test('edit during rank inference and deleted memory cannot reappear; timeout falls back to lexical',async t=>{
 const f=await fixture(t,[base]);mockEmbeddings(t);f.config.ext={'memory-retrieval':{enabled:true,endpoint:'http://127.0.0.1:18379/embeddings',timeoutMs:250}};
 await f.store.warmRetrieval();let finish;f.dsh.rank=()=>new Promise(r=>finish=r);
 const pending=f.store.recallHybrid('旧书',{chatId:'private:11111'});
 while(!finish)await new Promise(r=>setTimeout(r,1));
 f.store.remove(base.id);finish('[{"index":0,"score":0.95}]');assert.deepEqual(await pending,[]);
 f.store.add({text:'测试朋友喜欢清茶',chatId:'private:11111',about:'11111'});await f.store.warmRetrieval();f.dsh.rank=()=>new Promise(()=>{});
 const hold=setTimeout(()=>{},1000);t.after(()=>clearTimeout(hold));
 assert.match((await f.store.recallHybrid('清茶',{chatId:'private:11111',about:'11111'}))[0].it.text,/清茶/);
});
test('awaited prompt hook prepares the same query consumed by synchronous host context',async t=>{
 const f=await fixture(t,[{...base,text:'测试朋友下周要做毕业答辩',kind:'promise'}]);mockEmbeddings(t);
 f.config.ext={'memory-retrieval':{enabled:true,endpoint:'http://127.0.0.1:18379/embeddings'}};
 f.dsh.rank=async()=> '[{"index":0,"score":0.95}]';await f.store.warmRetrieval();
 const {default:mod}=await import(pathToFileURL(join(f.root,'modules/memory/index.js')).href);let prompt,context;
 mod.setup({core:{hub:f.hub,http:{query:()=>({}),body:async()=>({})}},dsh:f.dsh,config:()=>f.config,log:f.log,context:fn=>context=fn,every(){},on:(event,fn)=>{if(event==='prompt')prompt=fn},tool(){},route(){}});
 const chat={kind:'group',groupId:'22222',chatId:'group:22222'},query='明天上台有点慌';f.hub.lastTextOf=()=>query;
 await prompt([{type:'text',text:'群聊提示文字'}],{chat,queryText:query,speakers:['11111']});
 assert.match(context({chat,sessionId:'sim'}),/毕业答辩/);
});
test('PB-03 real embedding redirects use the actual memory BM25 fallback without forwarding text',async t=>{
 const {createServer}=await import('node:http'),{once}=await import('node:events');let forwarded=0;
 async function listen(server){server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));return 'http://127.0.0.1:'+server.address().port;}
 const target=await listen(createServer((req,res)=>{forwarded++;req.resume();res.end('{}');}));const origin=await listen(createServer((req,res)=>{req.resume();res.writeHead(307,{location:target.replace('127.0.0.1','localhost')});res.end();}));
 const f=await fixture(t,[base]);f.config.ext={'memory-retrieval':{enabled:true,endpoint:origin}};await f.store.warmRetrieval();assert.equal(f.store.retrievalStatus().lastWarmOk,false);
 const hits=await f.store.recallHybrid('旧书',{chatId:'private:11111',about:'11111'});assert.equal(hits[0].it.id,base.id);assert.equal(f.store.retrievalStatus().lastMode,'lexical-fallback');assert.equal(forwarded,0);
});
