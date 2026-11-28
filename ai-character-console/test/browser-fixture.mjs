import followupModule from '../../conversation-followup/index.mjs';
import {memoryFingerprint} from '../lib/memory-policy.mjs';
import lifeModule from '../../role-life/index.mjs';
import {join} from 'node:path';
// Only used by browser tests with an isolated temporary database.
import {createApp} from '../server.mjs';
import QRCode from 'qrcode';
const qr=await QRCode.toDataURL('https://example.test/fixture-only');
let persona={id:'dafeiyu',name:'大肥鱼',tags:['测试'],body:'测试用人格：自然回应对话。'};
let group={interjectChance:.15,cooldownSec:90,maxPerHour:6,minRelevance:.25,overrides:{'1000000002':{cooldownSec:90,burstMax:50}}};
let card={spec:'chara_card_v2',spec_version:'2.0',data:{name:'Claude',description:'测试世界背景',personality:'温柔认真',scenario:'书院',mes_example:'示例',character_book:{name:'测试世界书',entries:[{id:1,keys:['书院'],content:'测试书院设定',enabled:true,constant:false}]}}};
let worldState={chatId:'group:1000000002',scene:'书桌',activity:'看书',mood:'平静',source:'测试',updatedAt:new Date().toISOString()};
let settings={enabled:true,mode:'active',groupIds:['1000000002']};
let learning={ok:true,revision:1,notes:[],recent:[{id:'message-1',chatId:'group:1000000002',speaker:'测试群友',speakerId:'11111',text:'谢谢你啊',images:[],at:new Date().toISOString()}],candidates:[{chatId:'group:1000000002',phrase:'好耶',count:3,speakers:2}],chats:['group:1000000002'],lastRecall:[]};
const lifeRoutes={};let lifeTools;
const life=lifeModule.setup({dataDir:()=>join(process.env.QA_DATA,'life-data'),config:()=>({ownerQQ:'99999',allow:{groups:['1000000002']}}),use:()=>({legacyState:id=>id==='group:1000000002'?worldState:null}),context(){},tool:f=>lifeTools=f,defineTool:v=>v,route:(p,f)=>lifeRoutes[p]=f,core:{http:{body:async req=>req.payload}}});
await lifeTools({chat:{chatId:'group:1000000002'}})[1].execute({field:'likes',text:'雨天翻旧书',reason:'测试角色的虚构偏好提议，等待确认'});
const followupRoutes={},followupHooks={};let followupTools;
followupModule.setup({dataDir:()=>join(process.env.QA_DATA,'followup-data'),config:()=>({botQQ:'1000000001',ownerQQ:'99999',allow:{groups:['1000000002']}}),use:()=>null,on:(name,fn)=>followupHooks[name]=fn,context(){},tool:fn=>followupTools=fn,defineTool:v=>v,route:(p,fn)=>followupRoutes[p]=fn,onDispose(){},core:{http:{body:async r=>r.payload}}});
if(process.env.QA_FOLLOWUP==='1'){
 followupHooks.message({messageId:'feedback-message',chatId:'private:99999',userId:'99999',text:'不用总提醒我吃饭'});
 followupHooks.message({messageId:'agreement-message',chatId:'private:99999',userId:'99999',text:'明天记得给我发视频链接'});
 const tool=followupTools({chat:{kind:'private',userId:'99999',chatId:'private:99999'}})[0];
 await tool.execute({action:'propose',sourceId:'agreement-message',quote:'明天记得给我发视频链接',title:'分享视频链接',dueText:'明天',offerQuote:'明天我给你发视频链接'});
 followupHooks.reply('明天我给你发视频链接',{chatId:'private:99999'});
}
let fixtureMemories=[{id:'fixture-memory',text:'这是测试环境中待纠正的旧观察',source:'auto',chatId:'private:99999',about:'99999',at:Date.now()}];
const dsh={
 invalidate(){},
 state:async()=>({status:'online',source:'live',qqState:'connected',account:'1000000001',configGroup:structuredClone(group),modules:[{id:'conversation-followup',name:'相处反馈与聊天约定',enabled:true,running:'user'},{id:'role-life',name:'角色生活与稳定性格',enabled:true,running:'user'},{id:'social-learning',name:'语境注释与表达学习',enabled:true,running:'user'},{id:'claude-world',name:'角色世界与对话连续性',enabled:true,running:'user'},{id:'dafeiyu-social-understanding',name:'群聊理解',enabled:true,running:'user'}]}),
 persona:async()=>({...persona,raw:JSON.stringify(persona)}),
 understanding:async()=>({version:'test',settings:structuredClone(settings),analyzed:0,fallback:0,lastMs:null}),
 memories:async()=>structuredClone(fixtureMemories),
 conversations:async()=>[{at:Date.now(),speaker:'测试群友',role:'user',text:'这是测试对话',chatId:'group:1000000002'}],
 call:async(path,body)=>{
  if(path.startsWith('/ext/conversation-followup/'))return followupRoutes[path.slice('/ext/conversation-followup'.length)]({payload:body});
  if(path==='/memory/update'){const m=fixtureMemories.find(m=>m.id===body.id);if(memoryFingerprint(m)!==body.expectedFingerprint)return {ok:false,message:'记忆内容已变化'};Object.assign(m,{text:body.text,kind:body.kind,privacy:body.privacy});return {ok:true};}
  if(path.startsWith('/ext/role-life/'))return lifeRoutes[path.slice('/ext/role-life'.length)]({payload:body});
  if(path==='/ext/social-learning/bundle')return structuredClone(learning);
  if(path==='/ext/social-learning/note'){if(body.delete)learning.notes=learning.notes.filter(n=>n.id!==body.id);else{const n={...body.note,id:body.note.id||'note-'+learning.revision};learning.notes=learning.notes.filter(v=>v.id!==n.id);learning.notes.push(n);}learning.revision++;return {ok:true};}
  if(path==='/ext/social-learning/preview'){const notes=learning.notes.filter(n=>n.enabled&&n.chatId===body.chatId&&(!n.trigger||body.text.includes(n.trigger)));return {ok:true,ids:notes.map(n=>n.id),text:notes.map(n=>n.explanation).join('\n')};}
  if(path==='/stickers')return {ok:true,items:[{md5:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',name:'测试表情',tags:['测试']}]};
  if(path==='/ext/claude-world/editor/card'){if(body)card=structuredClone(body.value);return {ok:true,value:structuredClone(card)};}
  if(path==='/ext/claude-world/editor/states')return {ok:true,managedByLife:process.env.QA_LIFE==='1',items:worldState?[structuredClone(worldState)]:[]};
  if(path.startsWith('/ext/claude-world/editor/state?')){if(body)worldState=structuredClone(body.value);return {ok:true,value:structuredClone(worldState)};}
  if(path==='/persona/save'){persona=structuredClone(body);return {ok:true,persona};}
  if(path==='/save'){if(body.group)group=structuredClone(body.group);if(body.ext)settings=structuredClone(body.ext['dafeiyu-social-understanding']);return {ok:true};}
  throw Error('Unexpected fixture call: '+path);
 }
};
const originalDiagnostics={items:[{id:'fixture-trace',kind:'turn',query:'谢谢你啊',sourceMessageIds:['message-1'],bot:{qq:'1000000001',persona:'测试人格'},references:{revision:1,notes:[],images:['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],sources:[{id:'message-1',text:'谢谢你啊',speaker:'测试群友',images:['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],replyTo:''}]},chatId:'group:1000000002',createdAt:new Date().toISOString(),input:'测试群友：今天又加班',decision:{reply:true,reason:'被 @',mode:'must'},analysisState:'injected',analysisMs:200,analysis:{topic:'加班',intent:'吐槽',target:'测试群友',confidence:.8,approach:'轻松共鸣',uncertainty:'不确定是否需要建议',evidence:['今天又加班'],avoid:['说教']},outcome:'reply_generated',reply:'辛苦啦'}]};
if(process.env.QA_PRIVATE==='1')originalDiagnostics.items.push({id:'private-fixture',kind:'turn',chatId:'private:99999',createdAt:new Date().toISOString(),input:'可以用\n我是打错了',analysisState:'private_observed',reply:'知道啦，不把错字当习惯',outcome:'reply_generated',steering:[{query:'我是打错了'}],memoryUse:[{id:'fixture-memory',text:'测试普通趣事',disclosure:{origin:'包含私聊来源',level:'ordinary',sharing:'consider',reason:'结合关系与在场者判断'}}]});
dsh.diagnostics=async()=>originalDiagnostics;
dsh.replayDiagnostic=async traceId=>({ok:true,traceId,before:originalDiagnostics.items[0].analysis,after:{...originalDiagnostics.items[0].analysis,intent:'熟人调侃'},references:{notes:learning.notes.filter(n=>n.enabled)},added:learning.notes.map(n=>n.id),removed:[],changed:[],limitations:'同一份保存文字使用当前注释重新分析；测试环境不发QQ、不修改原轮次。'});
dsh.reconnect=async()=>({ok:true});
const napcat={configured:false,status:async expectedAccount=>({available:true,phase:'waiting_qrcode',isLogin:false,coreReady:false,expectedAccount,account:'',wrongAccount:false,checkedAt:new Date().toISOString()}),qr:async()=>({state:{phase:'waiting_qrcode'},image:qr,refreshAfterMs:35000})};
const app=createApp({primaryQQ:'1000000001',dataDir:process.env.QA_DATA,password:'browser-test-only-12345',dsh,napcat,startMonitor:false});
app.server.listen(6382,'127.0.0.1');
process.on('SIGTERM',async()=>{await app.close();process.exit(0);});
