import test from 'node:test';
import assert from 'node:assert/strict';
import mod from './index.mjs';
function fixture(){let c={ownerQQ:'123456',allow:{groups:['654321']},bili:{enabled:false},model:{reasoningEffort:'high'}};const routes={},tools=[],calls=[];const api={dataDir:()=>"/tmp/bili-video-unused-test-dir",config:()=>c,settings:()=>mod.defaults,lib:()=>({createBiliApi:()=>({}),parseCookie:()=>({}),wbiSign:()=>''}),ask:async o=>{calls.push(o);return '第一张红色，第二张蓝色。';},tool:f=>tools.push(f),defineTool:x=>x,rule:()=>{},route:(k,v)=>routes[k]=v,onDispose:()=>{},core:{http:{body:async()=>({})}}};const service=mod.setup(api);return {tools,routes,calls,full:service.full,change:v=>c=v};}
test('manual video tool does not enable or depend on automatic B站 patrol',async()=>{const f=fixture();const chat={kind:'private',userId:'123456'};const tool=f.tools[0]({chat})[0];assert.equal(tool.name,'bili_video_watch');assert.equal(f.tools[0]({chat:{kind:'private',userId:'999999'}}).length,0);f.change({ownerQQ:'999999',allow:{}});assert.equal((await tool.execute({link:'BV1xx411c7mD'})).ok,false);});
test('fixed multi-image probe uses image bytes and a separate nonthinking task',async()=>{const f=fixture();assert.equal((await f.routes['/probe']({method:'GET'})).ok,false);const r=await f.routes['/probe']({method:'POST'});assert.equal(r.passed,true);assert.equal(f.calls[0].images.length,2);assert.equal(Buffer.from(f.calls[0].images[0].data,'base64').subarray(1,4).toString(),'PNG');assert.equal(f.calls[0].cfg.model.reasoningEffort,'off');assert.equal((await f.routes['/probe']({method:'POST'})).ok,false);});
test('PA-01 HTTP start exposes a typed explicit retry, not an implicit string flag',async t=>{const seen=[];
 // Exercise the actual route with an injected body and a task-start spy.
 const make=body=>{const routes={},api={dataDir:()=>'/tmp/bili-video-unused-test-dir',config:()=>({}),settings:()=>mod.defaults,lib:()=>({createBiliApi:()=>({}),parseCookie:()=>({}),wbiSign:()=>''}),tool:()=>{},rule:()=>{},route:(k,v)=>routes[k]=v,onDispose:()=>{},core:{http:{body:async()=>body}}};const service=mod.setup(api);t.mock.method(service.full,'start',async(...args)=>{seen.push(args);return {id:'fixture',status:'running'};});return routes['/full/start'];};
 assert.equal((await make({link:'BV1xx411c7mD'})({method:'POST'})).ok,true);assert.equal(seen.at(-1)[1].retry,false);
 assert.equal((await make({link:'BV1xx411c7mD',retry:true})({method:'POST'})).ok,true);assert.equal(seen.at(-1)[1].retry,true);
 const count=seen.length;assert.equal((await make({link:'BV1xx411c7mD',retry:'true'})({method:'POST'})).ok,false);assert.equal(seen.length,count);
});
test('PA-01 QQ full-video actions distinguish status, repeated start and explicit retry',async t=>{const f=fixture(),seen=[];t.mock.method(f.full,'start',async(...args)=>{seen.push(args);return {id:'fixture',status:'completed'};});t.mock.method(f.full,'status',async id=>({id,status:'completed'}));
 const tool=f.tools[1]({chat:{kind:'private',userId:'123456'}})[0];await tool.execute({action:'start',link:'BV1xx411c7mD'});assert.equal(seen.at(-1)[1].retry,false);await tool.execute({action:'retry',link:'BV1xx411c7mD'});assert.equal(seen.at(-1)[1].retry,true);
 await tool.execute({action:'status',id:'fixture'});assert.equal(seen.length,2);assert.equal((await tool.execute({action:'oops'})).ok,false);
});
