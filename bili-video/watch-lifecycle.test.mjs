import test from 'node:test';
import assert from 'node:assert/strict';
import {access} from 'node:fs/promises';
import {createVideoService,framesFrom} from './engine.mjs';
import mod from './index.mjs';
const bv='BV1234567890';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
// Keep cleanup deterministic even when an earlier regression assertion fails.
function expectStopped(t,promise){const result=assert.rejects(promise,/停用/);result.catch(()=>{});t.after(()=>result.catch(()=>{}));return result;}
function fixture({boundary,extract:customExtract}={}){
 const entered=deferred(),release=deferred(),settings={enabled:true,frames:2},calls=[];let askCount=0,extractCount=0;
 const gate=async(stage,signal)=>{calls.push({stage,signal});if(stage===boundary){entered.resolve();await release.promise;}};
 const fetchImpl=async(url,options)=>{
  const u=new URL(url),stage=u.hostname==='b23.tv'?'resolve':u.pathname.endsWith('/nav')?'nav':u.pathname.endsWith('/playurl')?'playurl':u.pathname.endsWith('/v2')?'subtitles':'media';await gate(stage,options.signal);
  if(stage==='resolve')return new Response('',{status:302,headers:{location:'https://www.bilibili.com/video/'+bv}});
  if(stage==='nav')return Response.json({code:0,data:{wbi_img:{img_url:'https://fixture/a.png',sub_url:'https://fixture/b.png'}}});
  if(stage==='playurl')return Response.json({code:0,data:{dash:{video:[{height:360,width:640,codecs:'avc1',bandwidth:1,baseUrl:'https://fixture.bilivideo.com/video',backupUrl:['https://backup.bilivideo.com/video']}]}}});
  if(stage==='subtitles')return Response.json({code:0,data:{subtitle:{subtitles:[]}}});
  return new Response('synthetic video');
 };
 const dependencies={getCookie:()=>'',native:{view:async()=>{await gate('metadata');return {bvid:bv,cid:1,title:'fixture',duration:10};}},parseCookie:()=>({}),wbiSign:()=>'',settings:()=>settings,fetchImpl,
  extract:async(bytes,plan,options)=>{extractCount++;await gate('extract',options?.signal);return customExtract?customExtract(bytes,plan,options):plan.times.map(at=>({at,data:'fixture',mediaType:'image/jpeg'}));},
  ask:async()=>{askCount++;await gate('model');return 'OBSERVATION';}};
 const service=createVideoService(dependencies);
 return {service,dependencies,settings,calls,entered,release,get asks(){return askCount;},get extracts(){return extractCount;}};
}
for(const boundary of ['resolve','metadata','nav','playurl','media','subtitles','extract','model'])test(`PD-02 dispose during short watch ${boundary} prevents late success and subsequent work`,async t=>{
 const f=fixture({boundary});t.after(()=>{f.service.dispose();f.release.resolve();});
 const watching=f.service.watch({link:boundary==='resolve'?'https://b23.tv/fixture':bv}),rejected=expectStopped(t,watching);await f.entered.promise;
 const stoppedAt=f.calls.length;f.service.dispose();for(const c of f.calls)if(c.signal)assert.equal(c.signal.aborted,true);f.release.resolve();await rejected;
 assert.equal(f.calls.length,stoppedAt);assert.equal(f.asks,boundary==='model'?1:0);assert.equal(f.service.status().busy,false);assert.equal(f.service.status().last.failed,true);assert.equal(f.service.status().last.observation,undefined);assert.doesNotMatch(JSON.stringify(f.service.status()),/OBSERVATION/);
 await assert.rejects(f.service.watch({link:bv}),/停用/);assert.equal(f.calls.length,stoppedAt);
});
for(const boundary of ['metadata','extract','model'])test(`PD-02 settings disabled during ${boundary} discards work, then a fresh enabled call succeeds`,async t=>{
 const f=fixture({boundary});t.after(()=>{f.service.dispose();f.release.resolve();});const rejected=expectStopped(t,f.service.watch({link:bv}));await f.entered.promise;const stoppedAt=f.calls.length;f.settings.enabled=false;f.release.resolve();await rejected;assert.equal(f.calls.length,stoppedAt);assert.equal(f.service.status().last.failed,true);
 await assert.rejects(f.service.watch({link:bv}),/停用/);f.settings.enabled=true;assert.equal((await f.service.watch({link:bv})).ok,true);assert.equal(f.service.status().last.failed,undefined);
});
test('PD-02 a completed short watch remains successful after later dispose',async()=>{
 const f=fixture();const result=await f.service.watch({link:bv});assert.equal(result.ok,true);const last=f.service.status().last;f.service.dispose();assert.deepEqual(f.service.status().last,last);assert.equal(f.service.status().busy,false);await assert.rejects(f.service.watch({link:bv}),/停用/);
});
test('PD-02 short-watch cancellation reaches ffmpeg substitute and removes temporary media',async t=>{
 const entered=deferred(),release=deferred();let input,commandSignal;
 const f=fixture({extract:async(bytes,plan,options)=>framesFrom(bytes,plan,{...options,run:async(cmd,args,opts)=>{assert.equal(cmd,'/usr/bin/ffmpeg');input=args[args.indexOf('-i')+1];commandSignal=opts.signal;entered.resolve();await release.promise;opts.signal.throwIfAborted();throw Error('must abort before returning');}})});
 t.after(()=>{f.service.dispose();release.resolve();});const rejected=expectStopped(t,f.service.watch({link:bv}));await entered.promise;f.service.dispose();assert.equal(commandSignal.aborted,true);release.resolve();await rejected;await assert.rejects(access(input),{code:'ENOENT'});assert.equal(f.asks,0);
});
test('PD-02 actual module onDispose closes both full and short-watch entry points',async()=>{
 let dispose;const routes={},tools=[];
 const api={config:()=>({ownerQQ:'123',allow:{},model:{}}),settings:()=>mod.defaults,dataDir:()=>'/tmp/bili-video-unused-dispose-fixture',lib:()=>({createBiliApi:()=>({}),parseCookie:()=>({}),wbiSign:()=>''}),ask:async()=>{throw Error('no model calls expected');},tool:f=>tools.push(f),defineTool:x=>x,rule:()=>{},route:(key,handler)=>routes[key]=handler,onDispose:f=>dispose=f,core:{http:{body:async()=>({link:bv})}}};
 const service=mod.setup(api);dispose();await assert.rejects(service.watch({link:bv}),/停用/);await assert.rejects(service.full.start(bv),/停用/);assert.equal((await routes['/full/start']({method:'POST'})).ok,false);const stopped=await routes['/watch']({method:'POST'});assert.equal(stopped.ok,false);assert.match(stopped.message,/停用/);
 const tool=tools[0]({chat:{kind:'private',userId:'123'}})[0];await assert.rejects(tool.execute({link:bv}),/停用/);assert.equal(service.status().busy,false);
});
