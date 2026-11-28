import crypto from 'node:crypto';import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import {syncBuiltinESMExports}from'node:module';import {promisify}from'node:util';import {execFile}from'node:child_process';import {fileURLToPath}from'node:url';import {join}from'node:path';import {tmpdir}from'node:os';
import {createFullJobs}from'./full.mjs';
const run=promisify(execFile),cwd=fileURLToPath(new URL('../',import.meta.url)),bv='BV1234567890',unknown='ffffffff-ffff-4fff-8fff-ffffffffffff';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};},tick=()=>new Promise(r=>setTimeout(r,5));
async function until(fn){for(let i=0;i<600;i++){if(await fn())return;await tick();}throw Error('fixture did not settle');}
async function fixture(t){
 const dir=await fs.mkdtemp(join(tmpdir(),'bili-query-')),managers=[],releases=[];let loads=0;
 const options={dataDir:dir,settings:()=>({fullEnabled:true}),load:async()=>{loads++;return {info:{duration:10},media:Buffer.from('v'),audio:null,subtitleRows:[]};},extract:async(_b,p)=>p.times.map(at=>({at,data:'fixture',mediaType:'image/jpeg'})),ask:async()=> 'REPORT'};
 const make=(overrides={},factory=createFullJobs)=>{const j=factory({...options,...overrides});managers.push(j);return j;};
 t.after(async()=>{for(const j of managers)j.dispose();for(const release of releases)release();await until(()=>managers.every(j=>!j.busy()));await fs.rm(dir,{recursive:true,force:true});});
 return {dir,options,make,releases,get loads(){return loads;},quota:async()=>{try{return await fs.readFile(join(dir,'usage.json'),'utf8');}catch(e){if(e.code==='ENOENT')return null;throw e;}}};
}
async function intercept(method,wrap,fn){const original=fs[method];fs[method]=wrap(original);syncBuiltinESMExports();try{return await fn();}finally{fs[method]=original;syncBuiltinESMExports();}}
async function coldStatus(dir,id,bad){const script=`import fs from 'node:fs/promises';import {syncBuiltinESMExports}from'node:module';
if(process.env.QA_BAD){const original=fs.readdir;fs.readdir=async(path,...args)=>{const rows=await original(path,...args);return path===process.env.QA_DATA?[process.env.QA_BAD,...rows.filter(n=>n!==process.env.QA_BAD)]:rows;};syncBuiltinESMExports();}
const {createFullJobs}=await import('./bili-video/full.mjs');const j=createFullJobs({dataDir:process.env.QA_DATA,settings:()=>({fullEnabled:true}),load:async()=>{throw Error('must not load');}});console.log(JSON.stringify(await j.status(process.env.QA_ID)));j.dispose();`;
 const {stdout}=await run(process.execPath,['--input-type=module','-e',script],{cwd,env:{...process.env,QA_DATA:dir,QA_ID:id,QA_BAD:bad||''}});return JSON.parse(stdout);}

test('PE-01 a fresh alias/module-copy status sees the live owner without a BV lookup',async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred();f.releases.push(release.resolve);let signal;
 const a=f.make({load:async(b,o)=>{signal=o.signal;entered.resolve();await release.promise;return f.options.load(b,o);}}),first=await a.start(bv);await entered.promise;
 const alias=f.dir+'-alias';await fs.symlink(f.dir,alias);t.after(()=>fs.unlink(alias));const {createFullJobs:copy}=await import('./full.mjs?pe-query');const peer=f.make({dataDir:alias},copy),before=await f.quota();
 assert.equal((await peer.status(first.id)).status,'running');assert.equal((await peer.start(bv)).status,'running');assert.equal((await peer.status(first.id)).id,first.id);assert.equal(await f.quota(),before);assert.equal(signal.aborted,false);
 peer.dispose();assert.equal(signal.aborted,false);release.resolve();await until(()=>!a.busy());assert.equal((await a.status(first.id)).report,'REPORT');assert.equal(f.loads,1);
});
test('PE-01 direct status shares partial progress and persistence errors without touching disk',async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred();f.releases.push(release.resolve);const a=f.make({load:async(...args)=>{entered.resolve();await release.promise;return f.options.load(...args);}}),first=await a.start(bv);await entered.promise;
 await fs.mkdir(join(f.dir,bv+'.json.'+first.id+'.tmp'));release.resolve();await until(()=>!a.busy());const expected=await a.status(first.id);assert.equal(expected.status,'partial');assert.equal(expected.completedSegments,1);
 const disk=await fs.readFile(join(f.dir,bv+'.json'),'utf8'),quota=await f.quota(),peer=f.make();assert.deepEqual(await peer.status(first.id),expected);assert.deepEqual(await peer.status(first.id),await a.status(first.id));assert.match((await peer.start(bv)).persistenceError,/EISDIR|directory/i);assert.equal(await fs.readFile(join(f.dir,bv+'.json'),'utf8'),disk);assert.equal(await f.quota(),quota);assert.equal(f.loads,1);
});
test('PE-01 direct status finds an initial failed identity that could not be persisted',async t=>{
 const f=await fixture(t),a=f.make();
 await intercept('rename',original=>async(from,to)=>{if(to===join(f.dir,bv+'.json'))throw Object.assign(Error('fixture EACCES'),{code:'EACCES'});return original(from,to);},async()=>{
  await assert.rejects(a.start(bv),{code:'EACCES'});const known=await a.start(bv),peer=f.make();const direct=await peer.status(known.id);assert.equal(direct.status,'failed');assert.equal(direct.id,known.id);assert.match(direct.persistenceError,/EACCES/);assert.equal(f.loads,0);assert.equal(await f.quota(),null);await assert.rejects(fs.access(join(f.dir,bv+'.json')),{code:'ENOENT'});
 });
});
test('PE-01 owner disposal is visible immediately and historical borrowed ids retain their owner',async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred();f.releases.push(release.resolve);const a=f.make({ask:async()=>{entered.resolve();await release.promise;return 'LATE';}}),peer=f.make(),first=await a.start(bv);await entered.promise;await peer.start(bv);a.dispose();
 assert.equal((await peer.status(first.id)).status,'interrupted');assert.equal((await a.status(first.id)).status,'interrupted');assert.equal((await f.make().status(first.id)).status,'interrupted');assert.equal((await peer.start(bv)).status,'interrupted');
 const next=await peer.start(bv,{retry:true});await until(()=>!peer.busy());assert.notEqual(next.id,first.id);assert.equal((await peer.status(first.id)).status,'interrupted');assert.equal((await peer.status(next.id)).status,'completed');release.resolve();await until(()=>!a.busy());assert.equal((await peer.status(first.id)).status,'failed');assert.equal(JSON.parse(await fs.readFile(join(f.dir,bv+'.json'),'utf8')).id,next.id);assert.equal(JSON.parse(await f.quota()).length,2);
});
test('PE-01 same-realm live status and true cold-process recovery are distinguished',async t=>{
 const f=await fixture(t),release=deferred();f.releases.push(release.resolve);const a=f.make({load:async(...args)=>{await release.promise;return f.options.load(...args);}}),first=await a.start(bv),quota=await f.quota();assert.equal((await f.make().status(first.id)).status,'running');assert.equal((await coldStatus(f.dir,first.id)).status,'interrupted');assert.equal(await f.quota(),quota);release.resolve();await until(()=>!a.busy());
});
test('PE-01 status does not create missing directories, and scopes identity to its actual directory',async t=>{
 const f=await fixture(t),missing=join(f.dir,'missing'),empty=f.make({dataDir:missing});await assert.rejects(empty.status(unknown),/找不到任务/);await assert.rejects(empty.status('bad-id'),/编号无效/);await assert.rejects(fs.access(missing),{code:'ENOENT'});
 const release=deferred();f.releases.push(release.resolve);const a=f.make({load:async(...args)=>{await release.promise;return f.options.load(...args);}}),first=await a.start(bv),other=join(f.dir,'other');await fs.mkdir(other);const b=f.make({dataDir:other});await assert.rejects(b.status(first.id),/找不到任务/);await fs.writeFile(join(other,bv+'.json'),JSON.stringify({bvid:bv,id:first.id,status:'completed',report:'OTHER_DIRECTORY'}));assert.equal((await b.status(first.id)).report,'OTHER_DIRECTORY');assert.equal((await a.status(first.id)).status,'running');assert.equal((await fs.readdir(other)).length,1);release.resolve();await until(()=>!a.busy());
});
for(const raw of ['broken','null','{}'])test(`PE-01 cold status still isolates earlier corrupt entries (${raw})`,async t=>{
 const f=await fixture(t),a=f.make(),bad='BV0000000000.json';await fs.writeFile(join(f.dir,bad),raw);const first=await a.start(bv);await until(()=>!a.busy());const quota=await f.quota();const result=await coldStatus(f.dir,first.id,bad);assert.equal(result.status,'completed');assert.equal(result.report,'REPORT');assert.equal(await f.quota(),quota);assert.equal(f.loads,1);
});
test('PE-01 state published during a delayed disk read wins over the stale checkpoint',async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred(),media=deferred();f.releases.push(release.resolve,media.resolve);
 const future='11111111-1111-4111-8111-111111111111',old='22222222-2222-4222-8222-222222222222';
 await fs.writeFile(join(f.dir,bv+'.json'),JSON.stringify({bvid:bv,id:old,status:'completed',report:'OLD'}));
 const peer=f.make(),a=f.make({load:async(...args)=>{await media.promise;return f.options.load(...args);}});let armed=true;
 const originalUUID=crypto.randomUUID;crypto.randomUUID=()=>future;syncBuiltinESMExports();
 try{await intercept('readFile',original=>async(path,...args)=>{const raw=await original(path,...args);if(armed&&path===join(f.dir,bv+'.json')){armed=false;entered.resolve();await release.promise;}return raw;},async()=>{
  const querying=peer.status(future);await entered.promise;const next=await a.start(bv,{retry:true});assert.equal(next.id,future);release.resolve();const result=await querying;assert.equal(result.id,future);assert.equal(result.status,'running');assert.equal(JSON.parse(await f.quota()).length,1);media.resolve();await until(()=>!a.busy());
 });}finally{crypto.randomUUID=originalUUID;syncBuiltinESMExports();}
});

test('PE-01 disposed borrowed histories respect bounds while old models are still settling',async t=>{
 const f=await fixture(t),peer=f.make();let first;
 for(let i=0;i<70;i++){
  const entered=deferred(),release=deferred();f.releases.push(release.resolve);const bvid='BV'+String(i).padStart(10,'0'),date=Date.now()+i*86400001;
  const a=f.make({now:()=>date,ask:async()=>{entered.resolve();await release.promise;return 'LATE';}}),job=await a.start(bvid);await entered.promise;await peer.start(bvid);a.dispose();await peer.status(job.id);if(!first)first=job;
 }
 await assert.rejects(fs.access(join(f.dir,first.bvid+'.json')),{code:'ENOENT'});await assert.rejects(peer.status(first.id),/找不到任务/);
});
