import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync, readFileSync, copyFileSync, mkdirSync, chmodSync, statSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {patchAutomation, ORIGINAL_SHA, PATCHED_SHA} from './apply.mjs';
const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
const sandbox = mkdtempSync(join(tmpdir(), 'heybox-reviewed-'));
after(() => rmSync(sandbox, {recursive:true,force:true}));
mkdirSync(join(sandbox, 'lib'));
for (const name of ['automation.js','generator.js']) copyFileSync(join(fixtures,name),join(sandbox,'lib',name));
writeFileSync(join(sandbox,'package.json'),'{"type":"module"}');
patchAutomation(join(sandbox,'lib/automation.js'));
const {Automation} = await import(pathToFileURL(join(sandbox,'lib/automation.js')));

async function fixture(t,{offset=0,seen={},postsPerRound=1}={}){const dir=mkdtempSync(join(tmpdir(),'heybox-fresh-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));let posts=Array.from({length:30},(_,i)=>({linkid:String(100+i),title:'OLD_'+i})),active=true;const calls=[],a=new Automation({directory:dir,account:()=>({id:'fixture-account',identity:'synthetic-only',cookie:'unused'}),api:async(account,path,params)=>{calls.push({path,params});if(path==='/bbs/app/feeds'){const start=Number(params.offset);return{result:{links:posts.slice(start,start+4)}};}if(path==='/bbs/app/link/tree')return{result:{link:posts.find(x=>x.linkid===params.link_id)}};throw Error('write forbidden');},generate:()=>{throw Error('model forbidden');}});a.configure({enabled:true,postsPerRound,autoComment:false,autoReply:false,valleyOnly:false});const state=a.accountState({id:'fixture-account'});state.offset=offset;state.seen=seen;a.save();return{a,get state(){return a.accountState({id:'fixture-account'});},calls,insert:id=>posts.unshift({linkid:id,title:'FRESH_'+id}),run:()=>a.run('browse')};}

test('old persisted pagination cursor cannot hide a newly inserted head post on next round',async t=>{const f=await fixture(t,{offset:10});await f.run();f.insert('999');await f.run();assert.deepEqual(f.calls.filter(x=>x.path==='/bbs/app/feeds').map(x=>x.params.offset),['0','0']);assert.ok(f.state.watched['999']);assert.equal(f.state.offset,1);assert.ok(f.calls.every(x=>['/bbs/app/feeds','/bbs/app/link/tree'].includes(x.path)));});
test('seen head is skipped, reads within a round stay paginated, old seen and actions survive',async t=>{const seen=Object.fromEntries([100,101,102,103].map(n=>[String(n),1]));const f=await fixture(t,{offset:999,seen});f.state.actions={old:{status:'sent',at:1}};f.a.save();await f.run();assert.deepEqual(f.calls.filter(x=>x.path==='/bbs/app/feeds').map(x=>x.params.offset),['0','4']);assert.ok(f.state.watched['104']);assert.deepEqual(f.state.actions,{old:{status:'sent',at:1}});assert.ok([100,101,102,103].every(n=>f.state.seen[String(n)]===1));});
test('no new head never rereads seen post bodies and retains five page budget',async t=>{const seen=Object.fromEntries(Array.from({length:30},(_,i)=>[String(100+i),1]));const f=await fixture(t,{seen});await f.run();assert.equal(f.calls.length,5);assert.ok(f.calls.every(x=>x.path==='/bbs/app/feeds'));assert.equal(Object.keys(f.state.watched).length,30);});
test('empty feed terminates without a post read or a write',async t=>{const f=await fixture(t);f.a.api=async(account,path,params)=>{f.calls.push({path,params});return{result:{links:[]}};};await f.run();assert.equal(f.calls.length,1);assert.equal(f.state.offset,0);});
test('feed failure is explicit and does not mark posts as seen',async t=>{const f=await fixture(t,{offset:20});f.a.api=async()=>{throw Error('SYNTHETIC_FEED_UNAVAILABLE');};await f.run();assert.equal(Object.keys(f.state.seen).length,0);assert.ok(f.a.data.history.some(x=>x.type==='error'&&x.message==='SYNTHETIC_FEED_UNAVAILABLE'));});
test('disabled automation remains disabled and cannot call feed',async t=>{const f=await fixture(t);f.a.configure({enabled:false});await assert.rejects(async()=>f.run());assert.equal(f.calls.length,0);});

test('patch check is read-only; application and rerun preserve permissions and reviewed bytes', t => {
 const dir=mkdtempSync(join(tmpdir(),'heybox-patch-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,'automation.js');copyFileSync(join(fixtures,'automation.js'),file);chmodSync(file,0o640);
 const before=readFileSync(file),owner=statSync(file);
 assert.equal(patchAutomation(file,{checkOnly:true}).status,'needs-patch');assert.deepEqual(readFileSync(file),before);
 const oldMask=process.umask(0o077);
 try {assert.equal(patchAutomation(file).sha256,PATCHED_SHA);} finally {process.umask(oldMask);}
 const changed=readFileSync(file);
 assert.equal(statSync(file).mode&0o777,0o640);assert.equal(statSync(file).uid,owner.uid);assert.equal(statSync(file).gid,owner.gid);
 assert.equal(patchAutomation(file).status,'already-patched');assert.deepEqual(readFileSync(file),changed);
});
test('unknown source and symlink are refused without overwriting either target', t => {
 const dir=mkdtempSync(join(tmpdir(),'heybox-refuse-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const file=join(dir,'automation.js');
 const content=readFileSync(join(fixtures,'automation.js'),'utf8')+'\n// other terminal';writeFileSync(file,content);
 assert.throws(()=>patchAutomation(file),/source changed/);assert.equal(readFileSync(file,'utf8'),content);
 const link=join(dir,'linked.js');symlinkSync(file,link);assert.throws(()=>patchAutomation(link),/non-symlink/);assert.equal(readFileSync(file,'utf8'),content);
});
test('original deployed automation protection suite passes on the patched implementation', t => {
 mkdirSync(join(sandbox,'tests'));copyFileSync(join(fixtures,'automation-protection.mjs'),join(sandbox,'tests/automation-protection.mjs'));
 const guard=fileURLToPath(new URL('../../scripts/test-network-guard.mjs',import.meta.url));
 const env={...process.env};delete env.NODE_TEST_CONTEXT;
 const r=spawnSync(process.execPath,['--import',guard,'--test',join(sandbox,'tests/automation-protection.mjs')],{encoding:'utf8',timeout:30000,env});
 assert.equal(r.status,0,r.stdout+r.stderr);assert.match(r.stdout,/(?:#|ℹ) pass 26/);t.diagnostic('upstream automation protection: 26/26');
});
