import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createFullJobs} from './full.mjs';
const bv='BV1234567890';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
async function done(jobs,id){for(let i=0;i<300;i++){const job=await jobs.status(id);if(job.status!=='running'&&!jobs.busy())return job;await new Promise(r=>setTimeout(r,5));}throw Error('job stalled');}
async function quota(dir){try{return JSON.parse(await fs.readFile(join(dir,'usage.json'),'utf8'));}catch(e){if(e.code==='ENOENT')return [];throw e;}}
async function fixture(t){
 const dir=await fs.mkdtemp(join(tmpdir(),'bili-durability-'));let hold=false,gate=deferred(),loads=0;
 const options={dataDir:dir,settings:()=>({fullEnabled:true}),load:async()=>{loads++;if(hold)await gate.promise;return {info:{duration:10,title:'fixture'},media:Buffer.from('v'),audio:null,subtitleRows:[]};},extract:async(_b,p)=>p.times.map(at=>({at,data:'fixture',mediaType:'image/jpeg'})),ask:async()=> 'fixture report'};
 const jobs=createFullJobs(options);t.after(async()=>{jobs.dispose();gate.resolve();for(let i=0;i<300&&jobs.busy();i++)await new Promise(r=>setTimeout(r,5));await fs.rm(dir,{recursive:true,force:true});});
 return {dir,jobs,options,get loads(){return loads;},hold(){hold=true;gate=deferred();},release(){hold=false;gate.resolve();}};
}
async function intercept(method,wrap,run){const original=fs[method];fs[method]=wrap(original);syncBuiltinESMExports();try{return await run();}finally{fs[method]=original;syncBuiltinESMExports();}}

for(const prior of [false,true])test(`PB-01 latest partial survives checkpoint write failure and history churn (prior=${prior})`,async t=>{
 const f=await fixture(t);let previous;
 if(prior){previous=await f.jobs.start(bv);await done(f.jobs,previous.id);}
 f.hold();const current=await f.jobs.start(bv,{retry:prior});
 assert.equal(JSON.parse(await fs.readFile(join(f.dir,bv+'.json'),'utf8')).id,current.id);
 // Real filesystem failure, portable to root-run CI: a directory at this job's
 // private temporary filename makes both checkpoint/failure writes fail.
 await fs.mkdir(join(f.dir,bv+'.json.'+current.id+'.tmp'));f.release();
 const stopped=await done(f.jobs,current.id);assert.equal(stopped.status,'partial');assert.equal(stopped.completedSegments,1);assert.match(stopped.persistenceError,/EISDIR|directory/i);
 const before=await quota(f.dir);assert.equal((await f.jobs.start(bv)).id,current.id);assert.equal((await f.jobs.start(bv)).status,'partial');assert.equal(f.loads,prior?2:1);
 for(let i=0;i<21;i++){const bvid='BV'+String(i).padStart(10,'0');await fs.writeFile(join(f.dir,bvid+'.json'),JSON.stringify({bvid,id:'00000000-0000-4000-8000-'+String(i).padStart(12,'0'),status:'completed'}));await f.jobs.start(bvid);}
 assert.equal((await f.jobs.start(bv)).id,current.id);assert.equal((await f.jobs.status(current.id)).status,'partial');assert.deepEqual(await quota(f.dir),before);
 const recovered=createFullJobs(f.options);const saved=await recovered.start(bv);assert.equal(saved.id,current.id);assert.equal(saved.status,'partial');assert.match(saved.persistenceError,/EISDIR|directory/i);assert.equal(f.loads,prior?2:1);
 // A new manager in the same realm now shares the latest failed-write state.
 // A genuinely cold process must still recover the durable initial checkpoint.
 const cold=spawn(process.execPath,['--input-type=module','-e',`import {createFullJobs} from './bili-video/full.mjs';const j=createFullJobs({dataDir:process.env.QA_DATA,settings:()=>({fullEnabled:true}),load:async()=>{throw Error('must not load');}});console.log(JSON.stringify(await j.start('BV1234567890')));j.dispose();`],{cwd:fileURLToPath(new URL('../',import.meta.url)),env:{...process.env,QA_DATA:f.dir},stdio:['ignore','pipe','pipe']});
 let coldOutput='';cold.stdout.on('data',chunk=>coldOutput+=chunk);const [coldCode]=await once(cold,'exit');assert.equal(coldCode,0);const persisted=JSON.parse(coldOutput);assert.equal(persisted.id,current.id);assert.equal(persisted.status,'interrupted');assert.deepEqual(await quota(f.dir),before);
 const retry=await f.jobs.start(bv,{retry:true});assert.notEqual(retry.id,current.id);await done(f.jobs,retry.id);assert.equal((await quota(f.dir)).length,before.length+1);
});
for(const prior of [false,true])test(`PB-01/02 initial record failure rejects work and retains the latest error (prior=${prior})`,async t=>{
 const f=await fixture(t);let previous;
 if(prior){previous=await f.jobs.start(bv);await done(f.jobs,previous.id);}
 const initialLoads=f.loads,before=await quota(f.dir),target=join(f.dir,bv+'.json');
 await intercept('rename',original=>async(from,to)=>{if(to===target)throw Object.assign(Error('fixture EACCES'),{code:'EACCES'});return original(from,to);},async()=>{
  await assert.rejects(f.jobs.start(bv,{retry:prior}),{code:'EACCES'});
  const failed=await f.jobs.start(bv);assert.equal(failed.status,'failed');assert.match(failed.persistenceError,/EACCES/);if(previous){assert.notEqual(failed.id,previous.id);assert.equal(JSON.parse(await fs.readFile(target,'utf8')).id,previous.id);}
  assert.equal(f.loads,initialLoads);assert.deepEqual(await quota(f.dir),before);
 });
 const retried=await f.jobs.start(bv,{retry:true});await done(f.jobs,retried.id);assert.equal(f.loads,initialLoads+1);assert.equal((await quota(f.dir)).length,before.length+1);
});
test('PB-02 quota commit failure leaves a recoverable failed identity and never calls load',async t=>{
 const f=await fixture(t);let recordedId;
 await intercept('rename',original=>async(from,to)=>{if(to===join(f.dir,'usage.json')){const record=JSON.parse(await fs.readFile(join(f.dir,bv+'.json'),'utf8'));recordedId=record.id;assert.equal(record.status,'running');throw Object.assign(Error('fixture ENOSPC'),{code:'ENOSPC'});}return original(from,to);},async()=>{
  await assert.rejects(f.jobs.start(bv),{code:'ENOSPC'});assert.equal(f.loads,0);assert.deepEqual(await quota(f.dir),[]);
 });
 const result=await f.jobs.start(bv);assert.equal(result.id,recordedId);assert.equal(result.status,'failed');assert.match(result.error,/ENOSPC/);
 const restarted=createFullJobs(f.options);assert.equal((await restarted.start(bv)).id,recordedId);assert.equal((await restarted.start(bv)).status,'failed');assert.equal(f.loads,0);
});
test('PB-02 rejected quota preconditions do not replace a previous report',async t=>{
 const f=await fixture(t),first=await f.jobs.start(bv);await done(f.jobs,first.id);await fs.writeFile(join(f.dir,'usage.json'),JSON.stringify(Array(12).fill(Date.now())));
 await assert.rejects(f.jobs.start(bv,{retry:true}),/12条/);assert.equal((await f.jobs.start(bv)).id,first.id);assert.equal(JSON.parse(await fs.readFile(join(f.dir,bv+'.json'),'utf8')).id,first.id);assert.equal(f.loads,1);
});
test('PB-02 concurrent startup calls share one durable identity and one quota reservation',async t=>{
 const f=await fixture(t);f.hold();const results=await Promise.all([f.jobs.start(bv),f.jobs.start(bv),f.jobs.start(bv,{retry:true})]);assert.equal(new Set(results.map(x=>x.id)).size,1);assert.equal((await quota(f.dir)).length,1);assert.equal(f.loads,1);
 assert.equal(JSON.parse(await fs.readFile(join(f.dir,bv+'.json'),'utf8')).id,results[0].id);f.release();await done(f.jobs,results[0].id);
});

const workerScript=`import fs from 'node:fs/promises';import {syncBuiltinESMExports} from 'node:module';import {join} from 'node:path';import {createFullJobs} from './bili-video/full.mjs';
const dir=process.env.QA_DATA,bv='BV1234567890',stage=process.env.QA_STAGE;let armed=false,segments=0,emitted=false;setInterval(()=>{},1000);
async function emit(){if(emitted)return;emitted=true;const record=JSON.parse(await fs.readFile(join(dir,bv+'.json'),'utf8'));let ledger=[];try{ledger=JSON.parse(await fs.readFile(join(dir,'usage.json'),'utf8'));}catch{}console.log(JSON.stringify({record,quota:ledger.length}));}
const original=fs.rename;fs.rename=async(from,to)=>{if(armed&&stage==='before-quota'&&to===join(dir,'usage.json')){await emit();await new Promise(()=>{});}return original(from,to);};syncBuiltinESMExports();
const jobs=createFullJobs({dataDir:dir,settings:()=>({fullEnabled:true}),load:async()=>{segments=0;if(armed&&stage==='before-checkpoint'){await emit();await new Promise(()=>{});}return {info:{duration:120},media:Buffer.from('v'),audio:null,subtitleRows:[]};},extract:async(_b,p)=>p.times.map(at=>({at,data:'fixture',mediaType:'image/jpeg'})),ask:async o=>{if(armed&&o.images&&++segments===2&&stage==='after-checkpoint'){await emit();await new Promise(()=>{});}return 'fixture report';}});
if(process.env.QA_PRIOR==='1'){const old=await jobs.start(bv);while((await jobs.status(old.id)).status==='running')await new Promise(r=>setTimeout(r,5));}
armed=true;await jobs.start(bv,{retry:process.env.QA_PRIOR==='1'});`;
for(const stage of ['before-quota','before-checkpoint','after-checkpoint'])for(const prior of [false,true])test(`PB-02 real worker exit recovers ${stage}, prior=${prior}, without restarting or charging`,async t=>{
 const f=await fixture(t);const worker=spawn(process.execPath,['--input-type=module','-e',workerScript],{cwd:fileURLToPath(new URL('../',import.meta.url)),env:{...process.env,QA_DATA:f.dir,QA_STAGE:stage,QA_PRIOR:prior?'1':'0'},stdio:['ignore','pipe','pipe']});
 t.after(async()=>{if(worker.exitCode===null&&worker.signalCode===null){const ended=once(worker,'exit');worker.kill('SIGKILL');await ended;}});
 const lines=createInterface({input:worker.stdout}),[line]=await once(lines,'line'),saved=JSON.parse(line);const ended=once(worker,'exit');worker.kill('SIGKILL');await ended;lines.close();
 assert.equal(saved.record.status,'running');assert.equal(saved.quota,(prior?1:0)+(stage==='before-quota'?0:1));assert.equal(saved.record.completedSegments,stage==='after-checkpoint'?1:0);
 const recovered=await f.jobs.start(bv);assert.equal(recovered.id,saved.record.id);assert.equal(recovered.status,'interrupted');assert.equal(recovered.completedSegments,saved.record.completedSegments);assert.equal(f.loads,0);assert.equal((await quota(f.dir)).length,saved.quota);
 assert.equal((await f.jobs.start(bv)).id,saved.record.id);assert.equal((await quota(f.dir)).length,saved.quota);
 f.hold();const retry=await f.jobs.start(bv,{retry:true});assert.notEqual(retry.id,saved.record.id);assert.equal(f.loads,1);assert.equal((await quota(f.dir)).length,saved.quota+1);f.release();await done(f.jobs,retry.id);
});
test('PB-02 disposal while the initial record is pending stops quota and work, including concurrent callers',async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred();let first=true;
 await intercept('rename',original=>async(from,to)=>{if(to===join(f.dir,bv+'.json')&&first){first=false;entered.resolve();await release.promise;}return original(from,to);},async()=>{
  const starting=f.jobs.start(bv),rejected=assert.rejects(starting,/停用/);await entered.promise;const duplicate=f.jobs.start(bv),duplicateRejected=assert.rejects(duplicate,/停用/);f.jobs.dispose();release.resolve();await rejected;await duplicateRejected;
  assert.equal(f.loads,0);assert.equal(f.jobs.busy(),false);assert.deepEqual(await quota(f.dir),[]);
 });
});
for(const raw of ['broken','{}'])test(`PB-02 unreadable/corrupt persisted state cannot cause an implicit retry (${raw})`,async t=>{
 const f=await fixture(t);await fs.writeFile(join(f.dir,bv+'.json'),raw);await fs.writeFile(join(f.dir,'usage.json'),JSON.stringify([Date.now()]));
 await assert.rejects(f.jobs.start(bv),/记录不可读|记录损坏/);assert.equal(f.loads,0);assert.equal((await quota(f.dir)).length,1);
 const retry=await f.jobs.start(bv,{retry:true});await done(f.jobs,retry.id);assert.equal(f.loads,1);assert.equal((await quota(f.dir)).length,2);
});
test('PB-02 malformed quota entries fail closed before any new record or work',async t=>{
 const f=await fixture(t);for(const ledger of [[null],['0'],[{}]]){const raw=JSON.stringify(ledger);await fs.writeFile(join(f.dir,'usage.json'),raw);await assert.rejects(f.jobs.start(bv),/账本损坏/);assert.equal(f.loads,0);assert.equal(await fs.readFile(join(f.dir,'usage.json'),'utf8'),raw);await assert.rejects(fs.access(join(f.dir,bv+'.json')),{code:'ENOENT'});}
});
test('PB-02 a corrupted persisted identity is rejected until explicit retry',async t=>{
 const f=await fixture(t);await fs.writeFile(join(f.dir,bv+'.json'),JSON.stringify({bvid:bv,id:'invalid-id',status:'running'}));await assert.rejects(f.jobs.start(bv),/记录损坏/);assert.equal(f.loads,0);assert.deepEqual(await quota(f.dir),[]);
 const retry=await f.jobs.start(bv,{retry:true});await done(f.jobs,retry.id);assert.equal(f.loads,1);assert.equal((await quota(f.dir)).length,1);
});
