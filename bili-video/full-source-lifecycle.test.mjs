import test from 'node:test';
import assert from 'node:assert/strict';
import {createVideoService} from './engine.mjs';
const bv='BV1234567890',deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
function fixture(boundary){
 const entered=deferred(),release=deferred(),controller=new AbortController(),settings={fullEnabled:true},calls=[];let nav=0,subtitlesFail=false,videoFails=false;
 const gate=async(stage,signal)=>{calls.push({stage,signal});if(stage===boundary){entered.resolve();await release.promise;}};
 const service=createVideoService({settings:()=>settings,getCookie:()=>'',wbiSign:()=>'',
  native:{view:async()=>{await gate('metadata');return {bvid:bv,cid:1,duration:10,title:'fixture'};}},
  fetchImpl:async(url,{signal})=>{
   const u=new URL(url),stage=u.hostname==='b23.tv'?'resolve':u.pathname.endsWith('/nav')?(++nav===1?'play-nav':'subtitle-nav'):u.pathname.endsWith('/playurl')?'play':u.pathname.endsWith('/v2')?'subtitle-meta':u.pathname==='/sub'?'subtitle-body':u.pathname==='/audio'?'audio':u.hostname.startsWith('backup.')?'backup':'media';
   await gate(stage,signal);
   if(stage==='resolve')return new Response('',{status:302,headers:{location:'https://www.bilibili.com/video/'+bv}});
   if(stage.endsWith('-nav'))return Response.json({code:0,data:{wbi_img:{img_url:'https://fixture/a.png',sub_url:'https://fixture/b.png'}}});
   if(stage==='play')return Response.json({code:0,data:{dash:{video:[{width:640,height:360,codecs:'avc1',bandwidth:1,baseUrl:'https://fixture.bilivideo.com/video',backupUrl:['https://backup.bilivideo.com/video']}],audio:[{baseUrl:'https://fixture.bilivideo.com/audio',backupUrl:['https://backup.bilivideo.com/audio']}]}}});
   if(stage==='subtitle-meta')return Response.json({code:0,data:{subtitle:{subtitles:[{lan:'zh',subtitle_url:'https://fixture.hdslb.com/sub'}]}}});
   if(stage==='subtitle-body')return subtitlesFail?new Response('fixture unavailable',{status:503}):Response.json({body:[{from:0,to:10,content:'fixture subtitle'}]});
   if(stage==='media'&&videoFails)return new Response('fixture unavailable',{status:503});
   return new Response('synthetic media');
  }});
 return {service,controller,settings,calls,entered,release,setSubtitlesFail:()=>subtitlesFail=true,setVideoFails:()=>videoFails=true};
}
for(const boundary of ['resolve','metadata','play-nav','play','media','subtitle-nav','subtitle-meta','subtitle-body','audio'])for(const action of ['abort','disable','dispose'])test(`PF-02 real full loader ${action} at ${boundary} never starts a later request`,async t=>{
 const f=fixture(boundary);t.after(()=>{f.release.resolve();f.service.dispose();});
 const watching=f.service.loadFull(boundary==='resolve'?'https://b23.tv/fixture':bv,{signal:f.controller.signal}),rejected=assert.rejects(watching,/20分钟执行上限|停用/);rejected.catch(()=>{});
 await f.entered.promise;const count=f.calls.length;
 if(action==='abort')f.controller.abort(Error('达到完整分析20分钟执行上限'));else if(action==='disable')f.settings.fullEnabled=false;else f.service.dispose();
 f.release.resolve();await rejected;assert.equal(f.calls.length,count);assert.ok(!f.calls.some(c=>c.stage==='backup'));
 if(action==='abort')for(const call of f.calls.filter(c=>c.signal))assert.equal(call.signal.aborted,true);
});
test('PF-02 source guard retains healthy fallback and optional subtitle failure behavior',async()=>{
 const f=fixture();try{f.setSubtitlesFail();f.setVideoFails();const source=await f.service.loadFull(bv,{signal:f.controller.signal});assert.ok(source.media.length);assert.ok(source.audio.length);assert.equal(source.subtitleRows.length,0);assert.match(source.subtitleError,/字幕接口/);assert.ok(f.calls.some(c=>c.stage==='backup'));}finally{f.service.dispose();}
});
