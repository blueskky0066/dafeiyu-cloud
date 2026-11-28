import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createFullJobs} from './full.mjs';
const bv='BV1234567890';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const tick=()=>new Promise(r=>setTimeout(r,5));
async function until(check){for(let i=0;i<600;i++){if(await check())return;await tick();}throw Error('fixture condition stalled');}
async function done(jobs,id){await until(async()=>!jobs.busy()&&(await jobs.status(id)).status!=='running');return jobs.status(id);}
async function fixture(t){
 const dir=await fs.mkdtemp(join(tmpdir(),'bili-concurrent-')),managers=[],releases=[];let loads=0,asks=0;
 const options={dataDir:dir,settings:()=>({fullEnabled:true}),load:async()=>{loads++;return {info:{duration:10,title:'fixture'},media:Buffer.from('v'),audio:null,subtitleRows:[]};},extract:async(_b,p)=>p.times.map(at=>({at,data:'fixture',mediaType:'image/jpeg'})),ask:async()=>{asks++;return 'REPORT';}};
 const make=(overrides={},factory=createFullJobs)=>{const j=factory({...options,...overrides});managers.push(j);return j;};
 t.after(async()=>{for(const j of managers)j.dispose();for(const release of releases)release();await until(()=>managers.every(j=>!j.busy()));await fs.rm(dir,{recursive:true,force:true});});
 return {dir,options,make,releases,get loads(){return loads;},get asks(){return asks;},quota:()=>fs.readFile(join(dir,'usage.json'),'utf8').then(JSON.parse)};
}
async function intercept(method,wrap,run){const original=fs[method];fs[method]=wrap(original);syncBuiltinESMExports();try{return await run();}finally{fs[method]=original;syncBuiltinESMExports();}}
for(const retry of [false,true])test(`PD-01 overlapping instances share one durable BV identity (retry=${retry})`,async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred(),media=deferred(),peerReady=deferred();f.releases.push(release.resolve,media.resolve);
 const alias=f.dir+'-alias';await fs.symlink(f.dir,alias);t.after(()=>fs.unlink(alias));
 const {createFullJobs:copy}=await import('./full.mjs?pd-concurrent='+retry);
 const a=f.make({load:async(...args)=>{await media.promise;return f.options.load(...args);}}),b=f.make({dataDir:alias},copy);let armed=true;
 await intercept('rename',original=>async(from,to)=>{if(armed&&to===join(f.dir,bv+'.json')){armed=false;entered.resolve();await release.promise;}return original(from,to);},async()=>{
  const first=a.start(bv);await entered.promise;let second;
  await intercept('realpath',original=>async(path,...args)=>{const result=await original(path,...args);if(path===alias)peerReady.resolve();return result;},async()=>{
   second=b.start(bv,{retry});await peerReady.promise;await new Promise(setImmediate);release.resolve();
   const [ja,jb]=await Promise.all([first,second]);assert.equal(jb.id,ja.id);assert.equal(jb.status,'running');assert.equal((await f.quota()).length,1);assert.equal(f.loads,0);
   media.resolve();const result=await done(a,ja.id);assert.equal(result.status,'completed');assert.equal((await b.status(jb.id)).report,'REPORT');assert.equal(f.loads,1);assert.equal(f.asks,2);
   assert.equal((await b.start(bv)).id,ja.id);assert.equal((await f.quota()).length,1);
  });
 });
});
for(const retry of [false,true])test(`PD-01 queued peer observes failed initialization before deciding retry=${retry}`,async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred(),peerReady=deferred();f.releases.push(release.resolve);const a=f.make(),b=f.make();let oldId;
 await intercept('rename',original=>async(from,to)=>{
  if(to===join(f.dir,bv+'.json')){
   const record=JSON.parse(await fs.readFile(from,'utf8'));
   if(!oldId){oldId=record.id;entered.resolve();await release.promise;}
   if(record.id===oldId)throw Object.assign(Error('fixture EACCES'),{code:'EACCES'});
  }
  return original(from,to);
 },async()=>{
  const rejected=assert.rejects(a.start(bv),{code:'EACCES'});await entered.promise;
  await intercept('realpath',original=>async(...args)=>{const path=await original(...args);peerReady.resolve();return path;},async()=>{
   const second=b.start(bv,{retry});await peerReady.promise;await new Promise(setImmediate);release.resolve();await rejected;const result=await second;
   if(retry){assert.notEqual(result.id,oldId);await done(b,result.id);assert.equal(f.loads,1);assert.equal((await f.quota()).length,1);}
   else{assert.equal(result.id,oldId);assert.equal(result.status,'failed');assert.match(result.persistenceError,/EACCES/);assert.equal(f.loads,0);await assert.rejects(fs.readFile(join(f.dir,'usage.json')),{code:'ENOENT'});}
  });
 });
});
test('PD-01 terminal retries update all managers, including peers that cached an older report',async t=>{
 const f=await fixture(t),a=f.make(),b=f.make(),first=await a.start(bv);await done(a,first.id);assert.equal((await b.start(bv)).id,first.id);
 const second=await a.start(bv,{retry:true});await done(a,second.id);assert.notEqual(second.id,first.id);assert.equal((await b.start(bv)).id,second.id);
 const third=await b.start(bv,{retry:true});await done(b,third.id);assert.equal((await a.start(bv)).id,third.id);assert.equal(f.loads,3);assert.equal((await f.quota()).length,3);
});
test('PD-01 peers retain the latest partial after a write failure and require explicit retry',async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred();f.releases.push(release.resolve);const a=f.make({load:async(...args)=>{entered.resolve();await release.promise;return f.options.load(...args);}}),b=f.make();
 const first=await a.start(bv);await entered.promise;await fs.mkdir(join(f.dir,bv+'.json.'+first.id+'.tmp'));release.resolve();const partial=await done(a,first.id);assert.equal(partial.status,'partial');assert.match(partial.persistenceError,/EISDIR|directory/i);
 const peer=await b.start(bv);assert.equal(peer.id,first.id);assert.equal(peer.status,'partial');assert.match(peer.persistenceError,/EISDIR|directory/i);assert.equal((await f.quota()).length,1);assert.equal(f.loads,1);
 const retry=await b.start(bv,{retry:true});await done(b,retry.id);assert.notEqual(retry.id,first.id);assert.equal((await a.start(bv)).id,retry.id);assert.equal(f.loads,2);
});
for(const failure of ['record','quota'])test(`PD-01 failed ${failure} reservation is shared without charging or implicit work`,async t=>{
 const f=await fixture(t),a=f.make(),b=f.make(),target=join(f.dir,failure==='record'?bv+'.json':'usage.json');
 await intercept('rename',original=>async(from,to)=>{if(to===target)throw Object.assign(Error('fixture EACCES'),{code:'EACCES'});return original(from,to);},async()=>{
  await assert.rejects(a.start(bv),{code:'EACCES'});const failed=await b.start(bv);assert.equal(failed.status,'failed');assert.match(failed.error,/EACCES/);assert.equal(f.loads,0);assert.equal((await a.start(bv)).id,failed.id);
  if(failure==='record')assert.match(failed.persistenceError,/EACCES/);
 });
 await assert.rejects(fs.readFile(join(f.dir,'usage.json')),{code:'ENOENT'});const next=await b.start(bv,{retry:true});await done(b,next.id);assert.equal(f.loads,1);assert.equal((await f.quota()).length,1);
});
test('PD-01 disposing a borrowing manager does not abort the actual running owner',async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred();f.releases.push(release.resolve);let signal;
 const a=f.make({load:async(b,options)=>{signal=options.signal;entered.resolve();await release.promise;return f.options.load(b,options);}}),b=f.make();const first=await a.start(bv);await entered.promise;
 const borrowed=await b.start(bv,{retry:true});assert.equal(borrowed.id,first.id);b.dispose();assert.equal(signal.aborted,false);release.resolve();assert.equal((await done(a,first.id)).status,'completed');assert.equal(f.loads,1);assert.equal((await f.quota()).length,1);
});
test('PD-01 a disposed owner is recovered without work, and explicit takeover fences its late model',async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred();f.releases.push(release.resolve);const a=f.make({ask:async()=>{entered.resolve();await release.promise;return 'OLD';}}),b=f.make();const first=await a.start(bv);await entered.promise;a.dispose();
 const recovered=await b.start(bv);assert.equal(recovered.id,first.id);assert.equal(recovered.status,'interrupted');assert.equal((await f.quota()).length,1);
 const retry=await b.start(bv,{retry:true});assert.notEqual(retry.id,first.id);await done(b,retry.id);release.resolve();await done(a,first.id);assert.equal(JSON.parse(await fs.readFile(join(f.dir,bv+'.json'),'utf8')).id,retry.id);assert.equal((await b.start(bv)).report,'REPORT');assert.equal((await f.quota()).length,2);
});
test('PD-01 disposing a queued peer cannot reserve another identity or quota',async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred();f.releases.push(release.resolve);const a=f.make(),b=f.make();let armed=true;
 await intercept('rename',original=>async(from,to)=>{if(armed&&to===join(f.dir,bv+'.json')){armed=false;entered.resolve();await release.promise;}return original(from,to);},async()=>{
  const first=a.start(bv);await entered.promise;const rejected=assert.rejects(b.start(bv),/停用/);b.dispose();release.resolve();const j=await first;await rejected;await done(a,j.id);assert.equal(f.loads,1);assert.equal((await f.quota()).length,1);
 });
});
test('PD-01 a corrupt ledger fails closed without poisoning later shared operations',async t=>{
 const f=await fixture(t),a=f.make(),b=f.make();await fs.writeFile(join(f.dir,'usage.json'),'broken');await Promise.all([assert.rejects(a.start(bv),/账本不可读/),assert.rejects(b.start(bv),/账本不可读/)]);assert.equal(f.loads,0);
 await fs.writeFile(join(f.dir,'usage.json'),'[]');const j=await b.start(bv);await done(b,j.id);assert.equal((await a.start(bv)).id,j.id);assert.equal((await f.quota()).length,1);
});
test('PD-01 active shared identity survives more than 64 unrelated cached reads',async t=>{
 const f=await fixture(t),release=deferred();f.releases.push(release.resolve);const a=f.make({load:async(...args)=>{await release.promise;return f.options.load(...args);}}),b=f.make(),first=await a.start(bv);
 for(let i=0;i<70;i++){const bvid='BV'+String(i).padStart(10,'0'),id='00000000-0000-4000-8000-'+String(i).padStart(12,'0');await fs.writeFile(join(f.dir,bvid+'.json'),JSON.stringify({bvid,id,status:'completed'}));await b.start(bvid);}
 assert.equal((await b.start(bv,{retry:true})).id,first.id);release.resolve();await done(a,first.id);assert.equal(f.loads,1);assert.equal((await f.quota()).length,1);
});
