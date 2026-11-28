import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createFullJobs} from './full.mjs';
const bv='BV1234567890',bad='BV0000000000',unknown='ffffffff-ffff-4fff-8fff-ffffffffffff';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const tick=()=>new Promise(r=>setTimeout(r,5));
async function done(jobs,id){for(let i=0;i<600;i++){const job=await jobs.status(id);if(job.status!=='running'&&!jobs.busy())return job;await tick();}throw Error('fixture job did not settle');}
async function fixture(t){
 const dir=await fs.mkdtemp(join(tmpdir(),'bili-lifecycle-')),managers=[],releases=[];let loads=0;
 const options={dataDir:dir,settings:()=>({fullEnabled:true}),load:async()=>{loads++;return {info:{duration:120,title:'fixture'},media:Buffer.from('v'),audio:null,subtitleRows:[]};},extract:async(_b,p)=>p.times.map(at=>({at,data:'fixture',mediaType:'image/jpeg'})),ask:async()=> 'NEW_REPORT'};
 const make=(overrides={},factory=createFullJobs)=>{const jobs=factory({...options,...overrides});managers.push(jobs);return jobs;};
 t.after(async()=>{for(const jobs of managers)jobs.dispose();for(const release of releases)release();for(let i=0;i<600&&managers.some(j=>j.busy());i++)await tick();assert.ok(managers.every(j=>!j.busy()),'all fixture jobs settled');await fs.rm(dir,{recursive:true,force:true});});
 return {dir,options,make,releases,get loads(){return loads;},disk:()=>fs.readFile(join(dir,bv+'.json'),'utf8').then(JSON.parse),quota:()=>fs.readFile(join(dir,'usage.json'),'utf8').then(JSON.parse)};
}
async function intercept(method,wrap,run){const original=fs[method];fs[method]=wrap(original);syncBuiltinESMExports();try{return await run();}finally{fs[method]=original;syncBuiltinESMExports();}}

for(const phase of ['running','completed'])test(`PC-01 disposed model response cannot replace successor ${phase}`,async t=>{
 const f=await fixture(t),oldEntered=deferred(),oldRelease=deferred(),newEntered=deferred(),newRelease=deferred();f.releases.push(oldRelease.resolve,newRelease.resolve);
 const old=f.make({ask:async()=>{oldEntered.resolve();await oldRelease.promise;return 'OLD_REPORT';}}),a=await old.start(bv);await oldEntered.promise;old.dispose();
 const replacement=f.make({ask:async()=>{newEntered.resolve();if(phase==='running')await newRelease.promise;return 'NEW_REPORT';}});
 assert.equal((await replacement.start(bv)).status,'interrupted');const b=await replacement.start(bv,{retry:true});await newEntered.promise;
 if(phase==='completed')assert.equal((await done(replacement,b.id)).report,'NEW_REPORT');
 const before=await f.disk();assert.equal(before.id,b.id);oldRelease.resolve();assert.equal((await done(old,a.id)).status,'failed');
 assert.deepEqual(await f.disk(),before,'old failure must not touch successor record');
 newRelease.resolve();assert.equal((await done(replacement,b.id)).report,'NEW_REPORT');
 const fresh=f.make();assert.equal((await fresh.status(b.id)).report,'NEW_REPORT');assert.equal((await fresh.start(bv)).id,b.id);assert.equal(f.loads,2);assert.equal((await f.quota()).length,2);
});

for(const boundary of ['initial','checkpoint','completed','quota'])test(`PC-01 pending ${boundary} rename is ordered before successor takeover across module copies`,async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred(),newEntered=deferred(),newRelease=deferred();f.releases.push(release.resolve,newRelease.resolve);
 const old=f.make({ask:async()=> 'OLD_REPORT'});let captured,armed=true;
 // A different import URL models a module hot reload. A symlinked dataDir
 // must still join the same coordinator rather than creating another lock.
 const alias=f.dir+'-alias';await fs.symlink(f.dir,alias);t.after(()=>fs.unlink(alias));
 const {createFullJobs:reloadedFactory}=await import('./full.mjs?pc-regression='+boundary);
 await intercept('rename',original=>async(from,to)=>{
  if(armed&&(to===join(f.dir,bv+'.json')||to===join(f.dir,'usage.json'))){
   const record=JSON.parse(await fs.readFile(from,'utf8'));
   const match=boundary==='quota'?to.endsWith('/usage.json'):to===join(f.dir,bv+'.json')&&(boundary==='initial'?record.phase==='starting':boundary==='checkpoint'?record.completedSegments===1&&record.status==='running':record.status==='completed');
   if(match){armed=false;captured=record;entered.resolve();await release.promise;}
  }
  return original(from,to);
 },async()=>{
  const starting=old.start(bv),oldRejected=boundary==='initial'||boundary==='quota'?assert.rejects(starting,/停用/):null;
  let a;if(!oldRejected)a=await starting;await entered.promise;old.dispose();
  const replacement=f.make({dataDir:alias,ask:async()=>{newEntered.resolve();await newRelease.promise;return 'NEW_REPORT';}},reloadedFactory);
  const newStarting=replacement.start(bv,{retry:true});
  // The pending old rename owns the commit lock: new media work cannot begin.
  assert.equal(await Promise.race([newEntered.promise.then(()=> 'started'),new Promise(r=>setTimeout(()=>r('queued'),30))]),'queued');
  release.resolve();if(oldRejected)await oldRejected;else await done(old,a.id);
  const b=await newStarting;await newEntered.promise;
  const before=await f.disk();assert.equal(before.id,b.id);assert.equal(before.status,'running');assert.notEqual(b.id,captured.id);
  // The old failure handler has also settled; it cannot replace the new job.
  assert.equal(old.busy(),false);assert.deepEqual(await f.disk(),before);
  newRelease.resolve();assert.equal((await done(replacement,b.id)).report,'NEW_REPORT');
  const fresh=f.make();assert.equal((await fresh.status(b.id)).report,'NEW_REPORT');assert.equal((await fresh.start(bv)).id,b.id);
  assert.equal(f.loads,boundary==='initial'||boundary==='quota'?1:2);assert.equal((await f.quota()).length,boundary==='initial'?1:2);
 });
});

test('PC-01 overlapping instances serialize quota reservations for different videos',async t=>{
 const f=await fixture(t),release=deferred();f.releases.push(release.resolve);
 const a=f.make({load:async()=>{await release.promise;return f.options.load();}}),b=f.make({load:async()=>{await release.promise;return f.options.load();}});
 const [ja,jb]=await Promise.all([a.start(bv),b.start('BV9876543210')]);assert.equal((await f.quota()).length,2);release.resolve();await done(a,ja.id);await done(b,jb.id);
});

for(const kind of ['json','null','wrong-bv','invalid-id','invalid-status','unreadable'])test(`PC-02 status isolates unrelated ${kind} entry without new work`,async t=>{
 const f=await fixture(t),writer=f.make();
 const raw=kind==='json'?'broken':kind==='null'?'null':JSON.stringify({bvid:kind==='wrong-bv'?bv:bad,id:kind==='invalid-id'?'bad-id':unknown,status:kind==='invalid-status'?'invalid':'completed'});
 await fs.writeFile(join(f.dir,bad+'.json'),raw);const a=await writer.start(bv);await done(writer,a.id);const before=await f.quota();
 const fresh=f.make();
 // Force the faulty record first so the regression does not depend on OS
 // directory enumeration. Only names are reordered; reads remain real I/O.
 await intercept('readdir',original=>async(path,...args)=>{const names=await original(path,...args);return path===f.dir?[bad+'.json',...names.filter(n=>n!==bad+'.json')]:names;},async()=>{
  await intercept('readFile',original=>async(path,...args)=>{if(kind==='unreadable'&&path===join(f.dir,bad+'.json'))throw Object.assign(Error('fixture EACCES'),{code:'EACCES'});return original(path,...args);},async()=>{
   const saved=await fresh.status(a.id);assert.equal(saved.status,'completed');assert.equal(saved.report,'NEW_REPORT');assert.equal(saved.bvid,bv);
   await assert.rejects(fresh.status(unknown),/找不到任务/);
  });
 });
 assert.equal(f.loads,1);assert.deepEqual(await f.quota(),before);assert.equal((await fresh.start(bv)).id,a.id);
});

test('PC-02 a forged matching id in a mismatched filename is skipped',async t=>{
 const f=await fixture(t),writer=f.make(),a=await writer.start(bv);await done(writer,a.id);
 await fs.writeFile(join(f.dir,bad+'.json'),JSON.stringify({bvid:bv,id:a.id,status:'failed',report:'FORGED'}));const fresh=f.make();
 await intercept('readdir',original=>async(path,...args)=>{const names=await original(path,...args);return path===f.dir?[bad+'.json',...names.filter(n=>n!==bad+'.json')]:names;},async()=>assert.equal((await fresh.status(a.id)).report,'NEW_REPORT'));
});
test('PC-02 directory access failures report storage errors; absent directories and ids remain not found',async t=>{
 const f=await fixture(t),fresh=f.make();
 await assert.rejects(fresh.status(unknown),/找不到任务/);
 await intercept('readdir',original=>async(path,...args)=>{if(path===f.dir)throw Object.assign(Error('fixture EACCES'),{code:'EACCES'});return original(path,...args);},()=>assert.rejects(fresh.status(unknown),/存储不可读.*EACCES/));
 await fs.writeFile(join(f.dir,'not-a-directory'),'fixture');const invalid=f.make({dataDir:join(f.dir,'not-a-directory')});await assert.rejects(invalid.status(unknown),/存储不可读/);
 const missing=f.make({dataDir:join(f.dir,'missing')});await assert.rejects(missing.status(unknown),/找不到任务/);await assert.rejects(missing.status('bad'),/编号无效/);assert.equal(f.loads,0);
});
