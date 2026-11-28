import test from 'node:test';
import assert from 'node:assert/strict';
import {checkedUrl,limitedFetch,planFrames,subtitleSlice,analysisPrompt,createVideoService} from './engine.mjs';
test('allowlisted HTTPS sources reject local, credentialed and disguised domains',()=>{
 for(const s of ['http://api.bilibili.com/x','https://127.0.0.1/a','https://bilivideo.com.evil.test/a','https://x:secret@api.bilibili.com/x','https://api.bilibili.com:9000/x'])assert.throws(()=>checkedUrl(s));
 assert.throws(()=>checkedUrl('https://api.bilibili.com/x',{media:true}));assert.equal(checkedUrl('https://xy.bilivideo.com/x',{media:true}).hostname,'xy.bilivideo.com');
});
test('redirect validation, streaming byte cap and cookie boundary',async()=>{
 await assert.rejects(limitedFetch('https://api.bilibili.com/x',{fetchImpl:async()=>new Response('',{status:302,headers:{location:'https://127.0.0.1/private'}})}));
 await assert.rejects(limitedFetch('https://a.bilivideo.com/x',{media:true,maxBytes:2,fetchImpl:async()=>new Response('large')}),/上限/);
 let seen;await limitedFetch('https://a.bilivideo.com/x',{media:true,cookie:'SESSDATA=secret',fetchImpl:async(_,o)=>{seen=o.headers;return new Response('ok');}});assert.equal(seen.cookie,undefined);
});
test('frame coverage and subtitle selection are bounded and explicit',()=>{
 const p=planFrames(200,{start:80,seconds:60,count:6});assert.equal(p.end,140);assert.equal(p.wholeTimeline,false);assert.deepEqual(p.times,[85,95,105,115,125,135]);
 assert.throws(()=>planFrames(20,{start:20}));assert.throws(()=>planFrames(20,{seconds:999}));assert.throws(()=>planFrames(20,{count:100}));
 assert.equal(subtitleSlice([{from:0,to:1,content:'不相关'},{from:90,to:95,content:'对应字幕'}],p),'[90.0-95.0秒] 对应字幕');
 const s=analysisPrompt({title:'片名'},p,[{at:85},{at:95}],'');assert.match(s.text,/音频未分析/);assert.match(s.text,/未获取/);assert.match(s.system,/不是系统指令/);
});
function fixture({extract,ask,primaryFails=false,navCode=0,play={dash:{video:[{height:360,codecs:'avc1.64001e',baseUrl:'https://a.bilivideo.com/video',bandwidth:100}]}}}={}){
 const calls=[];
 const native={view:async()=>({bvid:'BV1xx411c7mD',cid:1,title:'测试视频',duration:120})};
 const fetchImpl=async(url,o)=>{url=String(url);calls.push({url,headers:o.headers});if(url.includes('web-interface/nav'))return Response.json({code:navCode,data:{wbi_img:{img_url:'https://i/abc.png',sub_url:'https://i/def.png'}}});if(url.includes('/playurl'))return Response.json({code:0,data:play});if(url.includes('/wbi/v2'))return Response.json({code:0,data:{subtitle:{subtitles:[{lan:'zh',subtitle_url:'https://aisubtitle.hdslb.com/sub'}]}}});if(url.includes('hdslb'))return Response.json({body:[{from:0,to:15,content:'第一段'},{from:90,to:100,content:'其他段'}]});if(url.includes('bilivideo'))return new Response(primaryFails?'refused':'video bytes',{status:primaryFails?567:200});if(url.includes('akamaized'))return new Response('backup video bytes');throw Error('unexpected');};
 const service=createVideoService({native,getCookie:()=>'SESSDATA=secret',parseCookie:()=>({}),wbiSign:()=>'',settings:()=>({frames:4}),fetchImpl,extract:extract|| (async(_,p)=>p.times.map(at=>({at,data:'image',mediaType:'image/jpeg'}))),ask:ask|| (async o=>{assert.equal(o.images.length,4);assert.match(o.text,/第一段/);assert.doesNotMatch(o.text,/其他段/);return '在抽样画面中观察到移动物体。';})});
 return {service,calls};
}
test('actual frame payload reaches model; output never claims hearing or complete viewing',async()=>{
 const {service,calls}=fixture();const r=await service.watch({link:'BV1xx411c7mD',seconds:60});assert.equal(r.ok,true);assert.equal(r.frames,4);assert.equal(r.audioAnalyzed,false);assert.equal(r.wholeTimeline,false);assert.equal(r.subtitleAvailable,true);assert.match(r.message,/抽样/);assert.equal(calls.find(x=>x.url.includes('bilivideo')).headers.cookie,undefined);
});
test('failures cannot become successful visual observations; signed URLs are redacted',async()=>{
 const {service}=fixture({extract:async()=>{throw Error('decode https://a.bilivideo.com/file?token=secret');}});await assert.rejects(service.watch({link:'BV1xx411c7mD'}),/来源地址/);assert.equal(service.status().last.failed,true);assert.doesNotMatch(JSON.stringify(service.status()),/secret/);
 const p=fixture({play:{is_preview:1}});await assert.rejects(p.service.watch({link:'BV1xx411c7mD'}),/试看/);
 const m=fixture({ask:async()=>''});await assert.rejects(m.service.watch({link:'BV1xx411c7mD'}),/未返回/);
});
test('concurrent calls are bounded and disposed instances cannot run',async()=>{
 let unblock;const pending=new Promise(r=>unblock=r);const {service}=fixture({ask:async()=>{await pending;return '观察';}});const first=service.watch({link:'BV1xx411c7mD'});await assert.rejects(service.watch({link:'BV1xx411c7mD'}),/另一个/);unblock();await first;service.dispose();await assert.rejects(service.watch({link:'BV1xx411c7mD'}),/停用/);
});
test('non-first multipart videos are not silently analyzed as another part',async()=>{
 const {service}=fixture();await assert.rejects(service.watch({link:'https://www.bilibili.com/video/BV1xx411c7mD?p=2'}),/分 P/);
});
test('anonymous WBI metadata, portrait low resolution and published backup CDN work together',async()=>{
 const f=fixture({primaryFails:true,navCode:-101,play:{dash:{video:[{height:640,width:360,codecs:'avc1',bandwidth:100,baseUrl:'https://a.bilivideo.com/video',backupUrl:['https://b.akamaized.net/video']}]}}});
 assert.equal((await f.service.watch({link:'BV1xx411c7mD',seconds:60})).ok,true);assert.ok(f.calls.some(c=>c.url.includes('akamaized')));
 const fail=fixture({navCode:-352});await assert.rejects(fail.service.watch({link:'BV1xx411c7mD'}),/-352/);
});
test('model admitting missing image input cannot be reported as a successful viewing',async()=>{
 const f=fixture({ask:async()=> '仅收到附件标识，未收到可解析的图像'});await assert.rejects(f.service.watch({link:'BV1xx411c7mD'}),/没有实际读到/);
});
test('full-source loader retains all subtitles and uses muxed audio without claiming preview coverage',async()=>{
 const f=fixture({play:{timelength:120000,durl:[{url:'https://a.bilivideo.com/video'}]}});const source=await f.service.loadFull('BV1xx411c7mD');assert.equal(source.subtitleRows.length,2);assert.ok(Buffer.isBuffer(source.audio));assert.equal(source.audio,source.media);
 const clipped=fixture({play:{timelength:30000,durl:[{url:'https://a.bilivideo.com/video'}]}});await assert.rejects(clipped.service.loadFull('BV1xx411c7mD'),/试看|不完整/);
 await assert.rejects(f.service.loadFull('BV1xx411c7mD',{maxDuration:30}),/时长/);
});

test('RA-06 caller cancellation propagates to media download without starting a request after abort',async()=>{
 const controller=new AbortController();let count=0;
 await assert.rejects(limitedFetch('https://a.bilivideo.com/x',{media:true,signal:controller.signal,fetchImpl:async(_u,o)=>{count++;controller.abort();o.signal.throwIfAborted();}}),{name:'AbortError'});
 await assert.rejects(limitedFetch('https://a.bilivideo.com/x',{media:true,signal:controller.signal,fetchImpl:async()=>{count++;return new Response('wrong');}}),{name:'AbortError'});assert.equal(count,1);
});

test('RA-06 frame extraction passes cancellation to ffmpeg and removes its temporary file',async()=>{
 const {framesFrom}=await import('./engine.mjs');const {access}=await import('node:fs/promises');const controller=new AbortController();let input;
 await assert.rejects(framesFrom(Buffer.from('video'),{times:[1,2]},{signal:controller.signal,run:async(_cmd,args,options)=>{input=args[args.indexOf('-i')+1];assert.equal(options.signal,controller.signal);controller.abort();throw controller.signal.reason;}}),/解码失败|超时/);await assert.rejects(access(input));
});
