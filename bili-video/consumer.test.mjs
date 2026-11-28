import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,access,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createFullJobs} from './full.mjs';
const bv='BV1234567890';
async function setup(t,overrides={}){
 const root=await mkdtemp(join(tmpdir(),'bili-consumer-')),dataDir=join(root,'reports');let enabled=true,loads=0;
 const jobs=createFullJobs({dataDir,settings:()=>({fullEnabled:true}),consumerAllowed:()=>enabled,
  load:async()=>{loads++;return {info:{duration:60,title:'synthetic'},media:Buffer.from('stub'),subtitleRows:[],audio:null};},
  extract:async(_b,p)=>p.times.map(at=>({at,data:'stub',mediaType:'image/jpeg'})),ask:async()=> '可核对的画面观察',...overrides});
 t.after(async()=>{jobs.dispose();for(let i=0;i<200&&jobs.busy();i++)await new Promise(r=>setTimeout(r,5));await rm(root,{recursive:true,force:true});});
 return {jobs,dataDir,pause(){enabled=false;},loads:()=>loads};
}
async function terminal(jobs,id){for(let i=0;i<300;i++){const job=await jobs.status(id);if(job.status!=='running'&&!jobs.busy())return job;await new Promise(r=>setTimeout(r,5));}throw Error('fixture did not stop');}
test('paused autonomous start refuses before directory, quota and work',async t=>{
 const f=await setup(t);f.pause();await assert.rejects(f.jobs.start(bv,{consumer:'autonomous'}),/停用/);await assert.rejects(access(f.dataDir));assert.equal(f.loads(),0);
});
test('pausing autonomous work aborts an outstanding load and preserves truthful failed progress',async t=>{
 let entered;const started=new Promise(r=>entered=r);let aborted=false;
 const f=await setup(t,{load:async(_bv,{signal})=>{entered();await new Promise((_,reject)=>signal.addEventListener('abort',()=>{aborted=true;reject(signal.reason);},{once:true}));}});
 const first=await f.jobs.start(bv,{consumer:'autonomous'});await started;f.pause();const end=await terminal(f.jobs,first.id);
 assert.equal(aborted,true);assert.equal(end.status,'failed');assert.equal(end.completedSegments,0);assert.equal(end.visualTimelineComplete,false);
 assert.equal(JSON.parse(await readFile(join(f.dataDir,bv+'.json'),'utf8')).id,first.id);assert.equal(JSON.parse(await readFile(join(f.dataDir,'usage.json'),'utf8')).length,1);
});
test('autonomous pause leaves explicit manual jobs available and rejects unknown consumers',async t=>{
 const f=await setup(t);f.pause();await assert.rejects(f.jobs.start(bv,{consumer:'unknown'}),/消费者/);const first=await f.jobs.start(bv);assert.equal((await terminal(f.jobs,first.id)).status,'completed');assert.equal(f.loads(),1);
});
