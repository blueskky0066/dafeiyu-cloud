import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createFullJobs} from './full.mjs';
const bv='BV1234567890',budget=20*60000;
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const tick=()=>new Promise(r=>setTimeout(r,5));
async function settled(jobs){for(let i=0;i<600;i++){if(!jobs.busy())return;await tick();}throw Error('fixture did not settle');}
async function fixture(t,boundary){
 const dir=await fs.mkdtemp(join(tmpdir(),'bili-budget-regression-')),base=Date.now(),entered=deferred(),release=deferred();
 let clock=base,armed=true;const calls=[],managers=[];
 const gate=async stage=>{if(armed&&stage===boundary){armed=false;entered.resolve();await release.promise;}};
 const options={dataDir:dir,now:()=>clock,settings:()=>({fullEnabled:true}),
  load:async(_bv,{signal})=>{calls.push({stage:'load',signal,elapsed:clock-base});await gate('load');return {info:{duration:120,title:'fixture'},media:Buffer.from('video'),audio:Buffer.from('audio'),subtitleRows:[]};},
  transcribe:async(_bytes,{signal})=>{calls.push({stage:'asr',signal,elapsed:clock-base});await gate('asr');return {ok:true,duration:120,segments:[]};},
  extract:async(_bytes,plan,{signal})=>{calls.push({stage:'extract',signal,elapsed:clock-base});await gate(plan.start?'last-extract':'first-extract');return plan.times.map(at=>({at,data:'fixture',mediaType:'image/jpeg'}));},
  ask:async o=>{const stage=o.images?(calls.filter(c=>c.stage==='segment').length?'last-model':'first-model'):'summary';calls.push({stage:o.images?'segment':'summary',elapsed:clock-base});await gate(stage);return o.images?'真实抽样画面中人物走向门口。':'VALID_REPORT';}};
 const make=()=>{const jobs=createFullJobs(options);managers.push(jobs);return jobs;},jobs=make();
 t.after(async()=>{release.resolve();for(const j of managers)j.dispose();for(const j of managers)await settled(j);await fs.rm(dir,{recursive:true,force:true});});
 return {dir,jobs,make,calls,gate,entered,release,expire:(offset=0)=>clock=base+budget+offset,reset:()=>clock=base,
  quota:async()=>{try{return JSON.parse(await fs.readFile(join(dir,'usage.json'),'utf8'));}catch(e){if(e.code==='ENOENT')return [];throw e;}},disk:()=>fs.readFile(join(dir,bv+'.json'),'utf8').then(JSON.parse)};
}
for(const boundary of ['load','asr','first-extract','first-model','last-extract','last-model','summary'])for(const offset of [0,1])test(`PF-02 ${boundary} at deadline+${offset} stops new work and cannot complete`,async t=>{
 const f=await fixture(t,boundary),start=await f.jobs.start(bv);await f.entered.promise;const count=f.calls.length;f.expire(offset);f.release.resolve();await settled(f.jobs);
 const result=await f.jobs.status(start.id),expected=boundary==='summary'?2:boundary.startsWith('last')?1:0;
 assert.equal(result.status,expected?'partial':'failed');assert.equal(result.completedSegments,expected);assert.equal(result.report,undefined);assert.equal(result.visualTimelineComplete,false);assert.equal(result.multimodalComplete,false);assert.match(result.error,/20分钟执行上限/);
 assert.equal(f.calls.length,count,'no later stage may start');assert.ok(f.calls.filter(c=>c.signal).every(c=>c.signal.aborted));assert.equal((await f.disk()).status,result.status);assert.equal((await f.quota()).length,1);
 const quota=JSON.stringify(await f.quota());assert.equal((await f.make().status(start.id)).status,result.status);assert.equal((await f.make().start(bv)).id,start.id);assert.equal(JSON.stringify(await f.quota()),quota);assert.equal(f.calls.length,count);
 f.reset();const retry=await f.jobs.start(bv,{retry:true});await settled(f.jobs);assert.notEqual(retry.id,start.id);assert.equal((await f.jobs.status(retry.id)).report,'VALID_REPORT');assert.equal((await f.quota()).length,2);
});
test('PF-02 budget minus one millisecond still allows valid completion and a later task gets its own budget',async t=>{
 const f=await fixture(t,'summary'),first=await f.jobs.start(bv);await f.entered.promise;f.expire(-1);f.release.resolve();await settled(f.jobs);assert.equal((await f.jobs.status(first.id)).status,'completed');
 const next=await f.jobs.start('BV9876543210');await settled(f.jobs);assert.equal((await f.jobs.status(next.id)).status,'completed');assert.equal((await f.quota()).length,2);
});
async function intercept(method,wrap,run){const original=fs[method];fs[method]=wrap(original);syncBuiltinESMExports();try{return await run();}finally{fs[method]=original;syncBuiltinESMExports();}}
for(const boundary of ['quota-read','initial-write','initial-rename','quota-write','quota-rename','checkpoint-write','checkpoint-rename','complete-write','complete-rename'])test(`PF-02 expired ${boundary} cannot start later work or leave completed on disk`,async t=>{
 const f=await fixture(t,boundary),method=boundary==='quota-read'?'readFile':boundary.endsWith('write')?'writeFile':'rename';let matched=false;
 await intercept(method,original=>async(...args)=>{
  const target=String(method==='rename'?args[1]:args[0]);
  if(!matched&&target.startsWith(f.dir+'/')){
   let stage;
   if(target.includes('usage.json'))stage='quota';
   else if(method!=='readFile'&&target.includes(bv+'.json')){const record=JSON.parse(method==='writeFile'?args[1]:await fs.readFile(args[0],'utf8'));stage=record.status==='completed'?'complete':record.completedSegments?'checkpoint':'initial';}
   if(stage&&boundary===stage+'-'+(method==='readFile'?'read':method==='writeFile'?'write':'rename')){matched=true;await f.gate(boundary);}
  }
  return original(...args);
 },async()=>{
  const starting=f.jobs.start(bv),outcome=starting.then(value=>({value}),error=>({error}));await f.entered.promise;const count=f.calls.length;f.expire();f.release.resolve();const result=await outcome;await settled(f.jobs);
  assert.equal(f.calls.length,count);assert.ok(f.calls.every(c=>c.elapsed<budget));
  if(boundary.startsWith('quota-')||boundary.startsWith('initial-')){assert.match(result.error?.message||'',/20分钟执行上限/);assert.equal(count,0);}else{assert.ok(result.value);}
  if(boundary==='quota-read'){await assert.rejects(fs.access(join(f.dir,bv+'.json')),{code:'ENOENT'});assert.equal((await f.quota()).length,0);}
  else{const disk=await f.disk();assert.equal(disk.status,boundary.startsWith('checkpoint')||boundary.startsWith('complete')?'partial':'failed');assert.match(disk.error,/20分钟执行上限/);assert.equal(disk.report,undefined);assert.equal(disk.visualTimelineComplete,false);assert.equal((await f.make().status(disk.id)).status,disk.status);}
  assert.ok((await fs.readdir(f.dir)).every(n=>!n.endsWith('.tmp')));
 });
});
test('PF-02 cumulative timer aborts a cooperative in-flight loader and is cleared on every exit',async t=>{
 // Replace only the budget timer; no real 20-minute wait or system clock edits.
 const originalSet=globalThis.setTimeout,originalClear=globalThis.clearTimeout,handles=new Map();let fired=0,cleared=0;
 // Fire the captured deadline only after the loader has attached its listener.
 // A real 20ms replacement also expired the healthy control on a busy Linux
 // filesystem, turning scheduler latency into an unrelated completion failure.
 globalThis.setTimeout=(fn,delay,...args)=>{if(delay!==budget)return originalSet(fn,delay,...args);const handle={unref(){return this;}};handles.set(handle,()=>{fired++;fn(...args);});return handle;};
 globalThis.clearTimeout=handle=>{if(handles.delete(handle)){cleared++;return;}return originalClear(handle);};
 t.after(()=>{globalThis.setTimeout=originalSet;globalThis.clearTimeout=originalClear;handles.clear();});
 const f=await fixture(t),loading=deferred();let received;
 const jobs=createFullJobs({dataDir:f.dir,settings:()=>({fullEnabled:true}),now:()=>1234567890000,load:async(_bv,{signal})=>{received=signal;await new Promise((_,reject)=>{signal.addEventListener('abort',()=>reject(signal.reason),{once:true});loading.resolve();});},ask:async()=>{throw Error('model must not run');}});
 t.after(()=>jobs.dispose());const first=await jobs.start(bv);await loading.promise;assert.equal(handles.size,1);[...handles.values()][0]();await settled(jobs);const result=await jobs.status(first.id);assert.equal(result.status,'failed');assert.match(result.error,/20分钟执行上限/);assert.equal(received.aborted,true);assert.equal(fired,1);assert.equal(cleared,1);assert.equal(handles.size,0);
 const next=await f.jobs.start(bv,{retry:true});await settled(f.jobs);assert.equal((await f.jobs.status(next.id)).status,'completed');assert.equal(handles.size,0,'successful exit also clears its timer');
 const entered=deferred(),release=deferred();
 const stopped=createFullJobs({dataDir:join(f.dir,'stopped'),now:()=>1234567890000,settings:()=>({fullEnabled:true}),load:async()=>{entered.resolve();await release.promise;return {info:{duration:10},media:Buffer.from('v'),subtitleRows:[]};}});
 t.after(()=>{stopped.dispose();release.resolve();});
 const pending=await stopped.start(bv);await entered.promise;stopped.dispose();assert.equal(handles.size,0,'dispose clears timer before an uncooperative step settles');release.resolve();await settled(stopped);assert.match((await stopped.status(pending.id)).error,/停用/);
});
