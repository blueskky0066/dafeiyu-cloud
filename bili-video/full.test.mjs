import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createFullJobs,fullPlan,transcribeAudio} from './full.mjs';
test('whole timeline partitions include a short tail and never stop at the intro',()=>{
 const plans=fullPlan(181,90,4);assert.deepEqual(plans.map(p=>[p.start,p.end]),[[0,90],[90,180],[180,181]]);
 for(let i=1;i<plans.length;i++)assert.equal(plans[i-1].end,plans[i].start);
 assert.throws(()=>fullPlan(40,0));assert.throws(()=>fullPlan(9000));
});
async function fixture(t,extra={}){
 const dataDir=await mkdtemp(join(tmpdir(),'bili-full-test-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
 const calls=[],source={info:{bvid:'BV1xx411c7mD',title:'测试',duration:181},media:Buffer.from('video'),audio:Buffer.from('audio'),subtitleRows:[{from:170,to:181,content:'结尾字幕'}]};
 const opts={dataDir,settings:()=>({fullEnabled:true,fullSegmentSeconds:90,fullFrames:4}),load:async()=>({...source}),extract:async(_,p)=>p.times.map(at=>({at,data:'image',mediaType:'image/jpeg'})),transcribe:async()=>({ok:true,duration:181,segments:[{from:100,to:110,content:'中间对白'}]}),ask:async o=>{calls.push(o);return o.images?'实际画面观察':'全片汇总，抽样不代表逐帧观看';},...extra};
 return {jobs:createFullJobs(opts),calls,opts};
}
async function done(jobs,id){for(let n=0;n<200;n++){const j=await jobs.status(id);if(j.status!=='running'&&!jobs.busy())return j;await new Promise(r=>setTimeout(r,5));}throw Error('test job stalled');}
test('complete job reads every segment, aligns speech/subtitles, and reuses proven cache',async t=>{
 const {jobs,calls,opts}=await fixture(t);const started=await jobs.start('BV1xx411c7mD');assert.equal(started.status,'running');
 const j=await done(jobs,started.id);assert.equal(j.status,'completed');assert.equal(j.completedSegments,3);assert.equal(j.visualTimelineComplete,true);assert.equal(j.multimodalComplete,true);assert.equal(j.audio.soundUnderstanding,false);
 assert.equal(calls.filter(c=>c.images).length,3);assert.match(calls[1].text,/中间对白/);assert.doesNotMatch(calls[0].text,/中间对白/);assert.match(calls[1].text,/结尾字幕/);assert.equal(calls.length,4);
 const restarted=createFullJobs(opts);const cached=await restarted.start('BV1xx411c7mD');assert.equal(cached.cached,true);assert.equal(cached.id,j.id);
});
test('failed middle segment preserves progress and cannot become full completion',async t=>{
 let n=0;const {jobs}=await fixture(t,{ask:async()=>{if(++n===2)throw Error('model failure');return '画面观察';}});const s=await jobs.start('BV1xx411c7mD');const j=await done(jobs,s.id);assert.equal(j.status,'partial');assert.equal(j.completedSegments,1);assert.equal(j.multimodalComplete,false);assert.equal(j.visualTimelineComplete,false);assert.equal(j.report,undefined);
});
test('empty speech is unknown speech evidence, while ASR failure cannot mean full audio processing',async t=>{
 const a=await fixture(t,{transcribe:async()=>({ok:true,duration:181,segments:[]})});const s=await a.jobs.start('BV1xx411c7mD');const j=await done(a.jobs,s.id);assert.equal(j.audio.recognizedSpeech,false);assert.match(j.audio.note,/不等于/);assert.equal(j.audio.wholeTrack,true);
 const b=await fixture(t,{transcribe:async()=>{throw Error('worker timeout');}});const k=await done(b.jobs,(await b.jobs.start('BV1xx411c7mD')).id);assert.equal(k.status,'completed');assert.equal(k.visualTimelineComplete,true);assert.equal(k.audio.processed,false);assert.equal(k.multimodalComplete,false);
});
test('shared busy gate, validation, and disabled full jobs prevent unbounded work',async t=>{
 const a=await fixture(t,{otherBusy:()=>true});await assert.rejects(a.jobs.start('BV1xx411c7mD'),/其他视频/);await assert.rejects(a.jobs.start('https://evil.test'),/BV号/);a.jobs.dispose();await assert.rejects(a.jobs.start('BV1xx411c7mD'),/停用/);
});
test('local ASR worker receives bytes through a private temporary file and cleans it up',async()=>{
 let path;const r=await transcribeAudio(Buffer.from('audio'),{dir:'/fixed/module',run:async(cmd,args,opts)=>{assert.equal(cmd,'/opt/bili-video-asr/bin/python');assert.equal(args[0],'/fixed/module/transcribe.py');path=args[1];assert.equal(opts.env.HF_HUB_OFFLINE,'1');return {stdout:JSON.stringify({ok:true,duration:3,segments:[]})};}});assert.equal(r.duration,3);const {access}=await import('node:fs/promises');await assert.rejects(access(path));
});
test('daily work quota survives restart and corrupt quota files fail closed',async t=>{
 const f=await fixture(t);await writeFile(join(f.opts.dataDir,'usage.json'),JSON.stringify(Array(12).fill(Date.now())));
 await assert.rejects(f.jobs.start('BV1xx411c7mD'),/12条/);const restarted=createFullJobs(f.opts);await assert.rejects(restarted.start('BV1xx411c7mD'),/12条/);
 await writeFile(join(f.opts.dataDir,'usage.json'),'broken');await assert.rejects(restarted.start('BV1xx411c7mD'),/不可读/);
});
test('completed report cache is bounded without pruning unrelated files',async t=>{
 const f=await fixture(t);for(let i=0;i<66;i++)await writeFile(join(f.opts.dataDir,'BV'+String(i).padStart(10,'0')+'.json'),'{}');await writeFile(join(f.opts.dataDir,'keep-note.txt'),'keep');
 const s=await f.jobs.start('BV1xx411c7mD');await done(f.jobs,s.id);const names=await readdir(f.opts.dataDir);assert.ok(names.filter(n=>/^BV/.test(n)).length<=64);assert.ok(names.includes('keep-note.txt'));
});

for(const boundary of ['load','transcribe','extract','segment-model','summary-model'])test(`RA-06 disposal during ${boundary} stops subsequent calls and never completes`,async t=>{
 let enter,release;const entered=new Promise(r=>enter=r),held=new Promise(r=>release=r);let calls=0,signal;
 const gate=async()=>{enter();await held;};
 const f=await fixture(t,{
  load:async(_bv,options)=>{signal=options.signal;if(boundary==='load')await gate();return {info:{bvid:'BV1xx411c7mD',title:'fixture',duration:10},media:Buffer.from('video'),audio:Buffer.from('audio'),subtitleRows:[]};},
  transcribe:async(_b,options)=>{assert.equal(options.signal,signal);if(boundary==='transcribe')await gate();return {ok:true,duration:10,segments:[]};},
  extract:async(_b,p,options)=>{assert.equal(options.signal,signal);if(boundary==='extract')await gate();return p.times.map(at=>({at,data:'image',mediaType:'image/jpeg'}));},
  ask:async options=>{calls++;if((options.images&&boundary==='segment-model')||(!options.images&&boundary==='summary-model'))await gate();return 'fixture observation';}
 });
 const job=await f.jobs.start('BV1xx411c7mD');await entered;
 f.jobs.dispose();assert.equal(signal.aborted,true);release();const result=await done(f.jobs,job.id);
 assert.notEqual(result.status,'completed');assert.equal(result.visualTimelineComplete,false);assert.equal(result.report,undefined);assert.match(result.error,/停用/);
 assert.equal(calls,boundary==='summary-model'?2:boundary==='segment-model'?1:0);
 assert.equal(result.completedSegments,boundary==='summary-model'?1:0);
});

test('RA-06 settings disabled during extraction prevents both segment and summary calls',async t=>{
 let enter,release,enabled=true,calls=0;const entered=new Promise(r=>enter=r),held=new Promise(r=>release=r);
 const f=await fixture(t,{settings:()=>({fullEnabled:enabled}),extract:async(_b,p)=>{enter();await held;return p.times.map(at=>({at,data:'image',mediaType:'image/jpeg'}));},ask:async()=>{calls++;return 'must not run';}});
 const job=await f.jobs.start('BV1xx411c7mD');await entered;enabled=false;release();const r=await done(f.jobs,job.id);assert.equal(calls,0);assert.equal(r.status,'failed');assert.match(r.error,/停用/);
});

test('RA-06 ASR receives abort signal and cleans temporary input on cancellation',async()=>{
 const controller=new AbortController();let input;
 await assert.rejects(transcribeAudio(Buffer.from('fixture'),{dir:'/fixed/module',signal:controller.signal,run:async(_cmd,args,options)=>{input=args[1];assert.equal(options.signal,controller.signal);controller.abort();throw controller.signal.reason;}}),{name:'AbortError'});
 const {access}=await import('node:fs/promises');await assert.rejects(access(input));
});

for(const terminal of ['completed','failed','partial'])test(`PA-01 repeated BV reads preserve ${terminal}, including missing audio, without quota; retry is explicit`,async t=>{
 let segments=0;
 const f=await fixture(t,{load:async()=>{if(terminal==='failed')throw Error('fixture failed');return {info:{duration:120,title:'fixture'},media:Buffer.from('video'),audio:null,subtitleRows:[]};},ask:async o=>{if(o.images&&terminal==='partial'&&++segments===2)throw Error('fixture partial');return 'fixture report';}});
 const first=await f.jobs.start('BV1xx411c7mD'),result=await done(f.jobs,first.id);assert.equal(result.status,terminal);assert.equal(result.multimodalComplete,false);
 const repeated=await f.jobs.start('BV1xx411c7mD');assert.equal(repeated.id,first.id);assert.equal(repeated.status,terminal);
 const restarted=createFullJobs({...f.opts,now:()=>Date.now()+13*3600000,otherBusy:()=>true});
 const cached=await restarted.start('BV1xx411c7mD');assert.equal(cached.id,first.id);assert.equal(cached.status,terminal);assert.equal(cached.cached,true);
 const {readFile}=await import('node:fs/promises');const quota=async()=>JSON.parse(await readFile(join(f.opts.dataDir,'usage.json'),'utf8'));
 assert.equal((await quota()).length,1);
 if(terminal==='completed'){assert.equal(cached.report,'fixture report');assert.equal(cached.visualTimelineComplete,true);}else assert.match(cached.error,/fixture/);
 const retry=await f.jobs.start('BV1xx411c7mD',{retry:true});assert.notEqual(retry.id,first.id);await done(f.jobs,retry.id);assert.equal((await quota()).length,2);
});
test('PA-01 even an explicit retry deduplicates an already running job',async t=>{
 let release;const held=new Promise(r=>release=r);const f=await fixture(t,{load:async()=>{await held;return {info:{duration:10},media:Buffer.from('v'),audio:null,subtitleRows:[]};}});
 const first=await f.jobs.start('BV1xx411c7mD');assert.equal((await f.jobs.start('BV1xx411c7mD')).id,first.id);assert.equal((await f.jobs.start('BV1xx411c7mD',{retry:true})).id,first.id);
 release();await done(f.jobs,first.id);const {readFile}=await import('node:fs/promises');assert.equal(JSON.parse(await readFile(join(f.opts.dataDir,'usage.json'),'utf8')).length,1);
});
test('PA-01 an interrupted persisted job is read back until explicitly retried',async t=>{
 const f=await fixture(t);const id='11111111-1111-4111-8111-111111111111';await writeFile(join(f.opts.dataDir,'BV1xx411c7mD.json'),JSON.stringify({id,bvid:'BV1xx411c7mD',status:'running',completedSegments:1}));
 const cached=await f.jobs.start('BV1xx411c7mD');assert.equal(cached.id,id);assert.equal(cached.status,'interrupted');assert.equal(f.calls.length,0);
 const {access}=await import('node:fs/promises');await assert.rejects(access(join(f.opts.dataDir,'usage.json')));
 const retry=await f.jobs.start('BV1xx411c7mD',{retry:true});assert.notEqual(retry.id,id);await done(f.jobs,retry.id);
});
test('PA-01 repeated terminal reads cannot evict the currently running job from the bounded map',async t=>{
 let release;const held=new Promise(r=>release=r);const f=await fixture(t,{load:async()=>{await held;return {info:{duration:10},media:Buffer.from('v'),audio:null,subtitleRows:[]};}});
 const active=await f.jobs.start('BV1xx411c7mD');
 for(let i=0;i<21;i++){const bvid='BV'+String(i).padStart(10,'0'),id='00000000-0000-4000-8000-'+String(i).padStart(12,'0');await writeFile(join(f.opts.dataDir,bvid+'.json'),JSON.stringify({bvid,id,status:'completed',multimodalComplete:false,report:'fixture'}));assert.equal((await f.jobs.start(bvid)).id,id);}
 assert.equal((await f.jobs.status(active.id)).status,'running');assert.equal((await f.jobs.start('BV1xx411c7mD')).id,active.id);
 release();await done(f.jobs,active.id);const {readFile}=await import('node:fs/promises');assert.equal(JSON.parse(await readFile(join(f.opts.dataDir,'usage.json'),'utf8')).length,1);
});
