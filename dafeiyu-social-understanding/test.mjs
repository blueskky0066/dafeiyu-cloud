import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAnalysis, createAnalyzer, install } from './index.mjs';
const valid = { topic:'加班', intent:'吐槽', target:'A', evidence:['又加班'], uncertainty:'无法判断是否求助', approach:'轻松共鸣', avoid:['说教'], confidence:0.9 };
function harness(ask, settings = {}, learning,memory) {
 const events = {}, routes = {}; let dispose;
 const cfg={botQQ:'22222',ownerQQ:'99999',allow:{private:['88888']},persona:{current:'claude'}};
 const api = { use:id=>id==='memory'?memory:learning, config:()=>cfg, core:{http:{body:async req=>req.body}}, on:(k,f)=>events[k]=f, route:(k,f)=>routes[k]=f, onDispose:f=>dispose=f, settings:()=>({enabled:true,mode:'active',groupIds:['g'],...settings}), ask, log:{warn:()=>{}} };
 const state=install(api); return {events,routes,dispose:()=>dispose(),state,cfg};
}
const info={chat:{kind:'group',groupId:'g',chatId:'group:g'}};
const content=[{type:'text',text:'[1] A：又加班'},{type:'image',data:'keep'}];
test('validates JSON and bounds output',()=>{assert.equal(parseAnalysis(JSON.stringify(valid)).intent,'吐槽');assert.throws(()=>parseAnalysis('{}'));assert.throws(()=>parseAnalysis(JSON.stringify({...valid,confidence:2})));});
test('adds reference and preserves original content including images',async()=>{const h=harness(async()=>JSON.stringify(valid));const out=await h.events.prompt(content,info);assert.deepEqual(out.slice(0,2),content);assert.match(out[2].text,/吐槽/);assert.equal(h.state.stats.analyzed,1);});
test('private, other groups, disabled and steering never call model',async()=>{const h=harness(()=>{throw Error('must not call')});for(const i of [{chat:{kind:'private'}},{chat:{kind:'group',groupId:'other'}},{...info,steer:true}]) assert.equal(await h.events.prompt(content,i),undefined);assert.equal(h.state.stats.fallback,0);const off=harness(()=>{throw Error('must not call')},{enabled:false});await off.events.prompt(content,info);assert.equal(off.state.stats.fallback,0);});
test('invalid result, low confidence and observe mode leave prompt untouched',async()=>{for(const [v,s] of [['bad',{}],[JSON.stringify({...valid,confidence:.2}),{}],[JSON.stringify(valid),{mode:'observe'}]]){const h=harness(async()=>v,s);assert.equal(await h.events.prompt(content,info),undefined);}});
test('timeout does not release real model slot; rejection is handled',async()=>{let calls=0,reject;const a=createAnalyzer(()=>{calls++;return new Promise((_,r)=>reject=r)},{timeoutMs:10});await assert.rejects(a({}),/timeout/);await assert.rejects(a({}),/busy/);assert.equal(calls,1);reject(Error('late'));await new Promise(r=>setTimeout(r,5));});
test('dispose prevents late result injection',async()=>{let resolve;const h=harness(()=>new Promise(r=>resolve=r));const p=h.events.prompt(content,info);await Promise.resolve();h.dispose();resolve(JSON.stringify(valid));assert.equal(await p,undefined);});
test('records reply relationships without claiming message and isolates groups',async()=>{let input;const h=harness(async o=>{input=JSON.parse(o.text);return JSON.stringify(valid)});assert.equal(h.events.message({...info.chat,text:'是的',userId:'B',messageId:'2',replyId:'1'}),undefined);h.events.message({kind:'group',groupId:'other',chatId:'group:other',text:'private context'});await h.events.prompt(content,info);assert.equal(input.relations.length,1);assert.equal(input.relations[0].replyTo,'1');});
test('overlapping analysis fails open instead of adding parallel model calls',async()=>{let resolve,calls=0;const a=createAnalyzer(()=>{calls++;return new Promise(r=>resolve=r)});const first=a({});await Promise.resolve();await assert.rejects(a({}),/busy/);resolve(JSON.stringify(valid));await first;assert.equal(calls,1);});
test('diagnostics associate query and silence without changing reply text',async()=>{const h=harness(async()=>JSON.stringify(valid));const q={...info,queryText:'又加班'};await h.events.prompt(content,q);assert.equal(h.events.reply('[沉默]',{chatId:'group:g',userText:'又加班'}),undefined);const items=h.routes['/traces']().items;assert.equal(items.length,1);assert.equal(items[0].outcome,'silent');assert.equal(items[0].analysis.intent,'吐槽');});
test('unrelated replies never overwrite the current analysis record',async()=>{const h=harness(async()=>JSON.stringify(valid));await h.events.prompt(content,{...info,queryText:'又加班'});h.events.reply('这是旧回复',{chatId:'group:g',userText:'其他输入'});const records=h.routes['/traces']().items;assert.equal(records.find(x=>x.kind==='turn').outcome,'awaiting_reply');assert.equal(records.find(x=>x.kind==='reply').outcome,'unmatched_reply');});
test('rejected decisions are recorded without triggering model work',()=>{const h=harness(()=>{throw Error('must not call')});assert.equal(h.events['group/decide']({reply:false,mode:'none',reason:'插话冷却中'},{msg:{...info.chat,text:'消息',nickname:'A'}}),undefined);const r=h.routes['/traces']().items[0];assert.equal(r.kind,'decision');assert.equal(r.decision.reason,'插话冷却中');});

test('snapshots references before async work and replay replaces notes without QQ posts or original trace mutation',async()=>{
 let explanation='反话',seen=[];const historical={revision:1,sources:[{id:'m1',text:'谢谢你啊',speaker:'A',images:[],replyTo:''}],messageIds:['m1'],images:[],notes:[{id:'n1',kind:'meaning',scope:'chat',explanation:'反话'}]};
 const learning={snapshot:(chat,query,ids,old)=>({...structuredClone(old||historical),notes:[{...historical.notes[0],explanation}],revision:explanation==='反话'?1:2})};
 const h=harness(async o=>{seen.push(JSON.parse(o.text));return JSON.stringify({...valid,intent:explanation});},{},learning);
 await h.events.prompt(content,{...info,queryText:'谢谢你啊',sourceMessageIds:['m1']});const original=h.routes['/traces']().items[0];explanation='自嘲';
 const result=await h.routes['/replay']({body:{traceId:original.id}});
 assert.equal(result.ok,true);assert.equal(result.before.intent,'反话');assert.equal(result.after.intent,'自嘲');assert.deepEqual(result.changed,['n1']);assert.equal(seen[1].bot.qq,'22222');assert.equal(seen[1].bot.persona,'claude');assert.deepEqual(seen[0].conversation,seen[1].conversation);assert.equal(h.routes['/traces']().items.length,1);assert.equal(h.routes['/traces']().items[0].analysis.intent,'反话');
 assert.equal((await h.routes['/replay']({body:{traceId:'absent'}})).ok,false);
});
test('old traces cannot replay, revoked groups disappear, and unrelated decisions are not reused',async()=>{
 const settings={};const h=harness(async()=>JSON.stringify(valid),settings);
 h.events['group/decide']({reply:true,reason:'old trigger'},{msg:{...info.chat,messageId:'old'}});
 await h.events.prompt(content,{...info,queryText:'new',sourceMessageIds:['new']});const record=h.routes['/traces']().items[0];assert.equal(record.decision,null);
 assert.equal((await h.routes['/replay']({body:{traceId:record.id}})).ok,false);
 settings.groupIds=[];assert.equal(h.routes['/traces']().items.length,0);
});

test('queued turn relationships exclude messages arriving after its source',async()=>{let input;const h=harness(async o=>{input=JSON.parse(o.text);return JSON.stringify(valid)});for(const [id,text] of [['m1','当前来源'],['m2','未来消息']])h.events.message({...info.chat,messageId:id,text});await h.events.prompt(content,{...info,sourceMessageIds:['m1']});assert.deepEqual(input.relations.map(r=>r.id),['m1']);});

test('private diagnostics passively records a turn, associates steering and memory preparation without calling another model',async()=>{
 let calls=0;const memory={contextLog:()=>[{at:Date.now(),chatId:'private:99999',items:[{id:'m1',text:'普通趣事',disclosure:{level:'ordinary',sharing:'consider'}}]}]};
 const h=harness(()=>{calls++;throw Error('private must not call model')},{},undefined,memory),chat={kind:'private',userId:'99999',chatId:'private:99999'};
 await h.events.prompt([{type:'text',text:'可以用'}],{chat,queryText:'可以用',sourceMessageIds:['p1']});await h.events.prompt([{type:'text',text:'我是打错了'}],{chat,queryText:'我是打错了',sourceMessageIds:['p2'],steer:true});
 h.events.reply('知道了，不把这次错字当习惯',{chatId:chat.chatId,userText:'我是打错了'});const r=h.routes['/traces']().items[0];assert.equal(calls,0);assert.equal(h.routes['/traces']().items.length,1);assert.equal(r.analysisState,'private_observed');assert.equal(r.steering[0].query,'我是打错了');assert.equal(r.outcome,'reply_generated');assert.equal(r.memoryUse[0].id,'m1');assert.equal((await h.routes['/replay']({body:{traceId:r.id}})).ok,false);
});
test('private diagnostics respects permitted contacts and its independent switch',async()=>{const h=harness(()=>{throw Error('must not run')});const chat={kind:'private',userId:'77777',chatId:'private:77777'};await h.events.prompt(content,{chat,queryText:'不在名单'});assert.equal(h.routes['/traces']().items.length,0);const off=harness(()=>{throw Error('must not run')},{privateDiagnostics:false});await off.events.prompt(content,{chat:{...chat,userId:'99999',chatId:'private:99999'}});assert.equal(off.routes['/traces']().items.length,0);});
