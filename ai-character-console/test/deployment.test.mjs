import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {syncRuntimeDropins} from '../deploy/runtime-dropins.mjs';

test('optional resources allow primary-only install, role provisioning and removal without touching administrator overrides',t=>{
 const root=mkdtempSync(join(tmpdir(),'console-unit-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const directory=join(root,'etc/systemd/system/cohabit-console.service.d');
 const base=readFileSync(new URL('../deploy/cohabit-console.service',import.meta.url),'utf8');
 assert.doesNotMatch(base,/\/srv\/(claude|gemini)-qqbot/);
 assert.deepEqual(syncRuntimeDropins({root}),[]);
 writeFileSync(join(directory,'99-admin.conf'),'[Service]\nEnvironment=LOCAL_SETTING=1\n');
 const provision=role=>{
  const home=join(root,`srv/${role}-qqbot`);
  mkdirSync(join(home,'napcat/config'),{recursive:true});
  writeFileSync(join(home,'napcat/config/webui.json'),'{}');
  mkdirSync(join(home,'plugins-data/aurabot/chatlog'),{recursive:true});
 };
 provision('claude');
 assert.deepEqual(syncRuntimeDropins({root}),['claude']);
 assert.match(readFileSync(join(directory,'30-runtime-claude.conf'),'utf8'),/LoadCredential=claude-napcat-webui:\/srv\/claude-qqbot/);
 assert.equal(existsSync(join(directory,'30-runtime-gemini.conf')),false);
 provision('gemini');assert.deepEqual(syncRuntimeDropins({root}),['claude','gemini']);
 rmSync(join(root,'srv/claude-qqbot/napcat/config/webui.json'));
 assert.deepEqual(syncRuntimeDropins({root}),['gemini']);
 assert.equal(existsSync(join(directory,'30-runtime-claude.conf')),false);
 assert.equal(readFileSync(join(directory,'99-admin.conf'),'utf8'),'[Service]\nEnvironment=LOCAL_SETTING=1\n');
});

test('existing local Grok resources keep their credential path and optional group',t=>{
 const root=mkdtempSync(join(tmpdir(),'console-grok-unit-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 mkdirSync(join(root,'srv/claude-qqbot/napcat/config'),{recursive:true});
 writeFileSync(join(root,'srv/claude-qqbot/napcat/config/webui.json'),'{}');
 mkdirSync(join(root,'srv/grok-qqbot/plugins-data/aurabot/chatlog'),{recursive:true});
 mkdirSync(join(root,'etc'),{recursive:true});writeFileSync(join(root,'etc/group'),'grok-qqbot:x:1234:\n');
 assert.deepEqual(syncRuntimeDropins({root}),['grok']);
 const content=readFileSync(join(root,'etc/systemd/system/cohabit-console.service.d/30-runtime-grok.conf'),'utf8');
 assert.match(content,/LoadCredential=grok-napcat-webui:\/srv\/claude-qqbot/);
 assert.match(content,/SupplementaryGroups=grok-qqbot/);
 assert.match(content,/\/srv\/grok-qqbot.*\/run\/cohabit-console\/grok-bot-data/);
});

// Replay real provisioning entrypoints with remapped filesystem roots and mocked
// external processes. No Docker, useradd or systemd operation is executed.
import * as fs from 'node:fs';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {Store} from '../lib/store.mjs';
for(const role of ['claude','gemini'])test(`${role} provisioning installs its console resources before reload and restart`,t=>{
 const root=mkdtempSync(join(tmpdir(),'console-provision-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 // The repository itself can live under /var or /opt on a Linux verifier.
 const sourceRoot=fileURLToPath(new URL('../../',import.meta.url));
 const mapped=value=>typeof value==='string'&&!value.startsWith(sourceRoot)&&/^\/(srv|etc|var|opt)\//.test(value)?join(root,value):value;
 const init=new Store(join(root,'var/lib/cohabit-console'));
 if(role==='claude')init.create({id:'claude',name:'Claude',provider:'claude',config:{model:'claude-sonnet-5-5'}});
 init.update(role,{apiKey:'isolated-test-key'},init.get(role).version);init.close();
 for(const path of ['/srv/dsh/plugins-data/aurabot/config.json','/srv/gemini-gateway/gateway.token']){
  mkdirSync(join(mapped(path),'..'),{recursive:true});
  writeFileSync(mapped(path),path.endsWith('.json')?JSON.stringify({ownerQQ:'12345',botQQ:'98765',allow:{groups:['123456']}}):'isolated-gateway-key');
 }
 const moduleDir=mapped('/srv/dsh/plugins-data/aurabot/modules/dafeiyu-social-understanding');mkdirSync(moduleDir,{recursive:true});
 for(const name of ['index.mjs','trace-store.mjs'])writeFileSync(join(moduleDir,name),'// isolated module fixture');
 const calls=[];
 const execFileSync=(command,args)=>{
  calls.push([command,...args]);
  if(command==='id')return '1234';
  if(command==='getent')return 'cohabit-console:x:4321:';
  if(command==='docker'&&args[0]==='inspect')return 'fixture-image-id';
  if(command==='systemctl'&&args[0]==='daemon-reload')assert.ok(existsSync(join(root,`etc/systemd/system/cohabit-console.service.d/30-runtime-${role}.conf`)));
  return '';
 };
 mkdirSync(join(root,'etc/systemd/system'),{recursive:true});
 const sourceUrl=new URL(`../deploy/${role}/provision.mjs`,import.meta.url);
 const source=readFileSync(sourceUrl,'utf8').replace(/^import .*;\n/gm,'').replaceAll('import.meta.url',JSON.stringify(sourceUrl.href));
 const dependencies={
  readFileSync:(p,...args)=>fs.readFileSync(mapped(p),...args),writeFileSync:(p,...args)=>fs.writeFileSync(mapped(p),...args),
  mkdirSync:(p,...args)=>fs.mkdirSync(mapped(p),...args),existsSync:p=>fs.existsSync(mapped(p)),
  symlinkSync:(target,path)=>fs.symlinkSync(mapped(target),mapped(path)),chownSync:()=>{},
  chmodSync:(p,...args)=>fs.chmodSync(mapped(p),...args),copyFileSync:(a,b)=>fs.copyFileSync(mapped(a),mapped(b)),
  join,randomBytes,execFileSync,fileURLToPath,Store:class extends Store{constructor(path){super(mapped(path));}},
  syncRuntimeDropins:()=>syncRuntimeDropins({root}),process:{getuid:()=>0,env:{[role.toUpperCase()+'_BOT_QQ']:'2000012345'}},console:{log:()=>{}}
 };
 new Function(...Object.keys(dependencies),source)(...Object.values(dependencies));
 const saved=new Store(join(root,'var/lib/cohabit-console'));
 try{assert.ok(JSON.parse(saved.setting('runtime-bindings'))[role]);}finally{saved.close();}
 assert.ok(existsSync(join(root,`etc/systemd/system/cohabit-console.service.d/30-runtime-${role}.conf`)));
 assert.ok(calls.some(call=>call.join(' ')==='systemctl try-restart cohabit-console.service'));
});

import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
test('console install replays with primary only, incomplete role resources and an installed role',async t=>{
 const root=fs.realpathSync(mkdtempSync(join(tmpdir(),'console-install-')));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const release=join(root,'opt/cohabit-console/releases/test');
 const commands=join(root,'usr/local/bin'),nodeBin=join(root,'usr/local/node22bin/node');
 mkdirSync(join(release,'deploy'),{recursive:true});mkdirSync(join(release,'node_modules/qrcode'),{recursive:true});
 mkdirSync(commands,{recursive:true});mkdirSync(join(nodeBin,'..'),{recursive:true});mkdirSync(join(root,'etc/systemd/system'),{recursive:true});
 writeFileSync(join(release,'server.mjs'),'export {};');
 for(const name of ['cohabit-console.service','runtime-dropins.mjs'])fs.copyFileSync(new URL('../deploy/'+name,import.meta.url),join(release,'deploy',name));
 const executable=(path,source)=>{writeFileSync(path,source,{mode:0o755});};
 executable(join(commands,'id'),'#!/bin/sh\necho 0\n');
 executable(join(commands,'systemctl'),`#!/bin/sh\nprintf '%s\\n' "$*"  >> '${root}/systemctl-calls'\nif [ "$1" = restart ] && [ -f '${root}/fail-once' ]; then rm '${root}/fail-once'; exit 1; fi\n`);
 // Retain real install semantics except ownership; no fixture system users exist.
 executable(join(commands,'install'),'#!/bin/bash\nargs=(); while (( $# )); do case "$1" in -o|-g) shift 2;; *) args+=("$1"); shift;; esac; done\nexec /usr/bin/install "${args[@]}"\n');
 // The permission guard is not under test; filesystem operations run with a root
 // prefix while preserving the actual drop-in generator and node syntax checks.
 executable(nodeBin,`#!${process.execPath}\nconst {spawnSync}=require('node:child_process');const {pathToFileURL}=require('node:url');const args=process.argv.slice(2);if(args[0].endsWith('/runtime-dropins.mjs')){import(pathToFileURL(args[0]).href).then(m=>m.syncRuntimeDropins({root:${JSON.stringify(root)}}));}else{const r=spawnSync(${JSON.stringify(process.execPath)},args,{stdio:'inherit'});process.exit(r.status??1);}\n`);
 const healthScript = "const s=require('node:http').createServer((_,r)=>r.end(JSON.stringify({ok:true})));s.listen(0,'127.0.0.1',()=>console.log(s.address().port));";
 const health = spawn(process.execPath,['-e',healthScript],{stdio:['ignore','pipe','ignore']});
 t.after(()=>health.kill());
 const port = String((await once(health.stdout,'data'))[0]).trim();
 const installer=fileURLToPath(new URL('../deploy/install.sh',import.meta.url));
 const env={...process.env,DAFEIYU_ROOT:root,CONSOLE_TEST_HEALTH_URL:'http://127.0.0.1:'+port,PATH:commands+':'+process.env.PATH};
 const run=(...args)=>{const result=spawnSync('bash',[installer,...(args.length?args:[release])],{env,encoding:'utf8'});assert.equal(result.status,0,result.stderr);return result.stdout.match(/Rollback receipt: (.+)/)[1];};
 const dropin=join(root,'etc/systemd/system/cohabit-console.service.d/30-runtime-claude.conf');
 run();assert.equal(existsSync(dropin),false);
 mkdirSync(join(root,'srv/claude-qqbot/napcat/config'),{recursive:true});
 writeFileSync(join(root,'srv/claude-qqbot/napcat/config/webui.json'),'{}');
 run();assert.equal(existsSync(dropin),false);
 mkdirSync(join(root,'srv/claude-qqbot/plugins-data/aurabot/chatlog'),{recursive:true});
 run();assert.equal(existsSync(dropin),true);
 assert.equal(fs.readlinkSync(join(root,'opt/cohabit-console/current')),release);
 assert.equal(readFileSync(join(root,'systemctl-calls'),'utf8').split('\n').filter(x=>x==='restart cohabit-console').length,3);
 const second=release+'-next';fs.cpSync(release,second,{recursive:true});
 const receipt=run(second);run(second);
 assert.equal(readFileSync(join(root,'var/lib/cohabit-console/previous-release'),'utf8').trim(),release);
 run('--rollback',receipt);assert.equal(fs.readlinkSync(join(root,'opt/cohabit-console/current')),release);
 const previousFile=join(root,'var/lib/cohabit-console/previous-release');
 const previousState=existsSync(previousFile)?readFileSync(previousFile,'utf8'):null;
 const unit=join(root,'etc/systemd/system/cohabit-console.service');
 const oldUnit=readFileSync(unit);
 writeFileSync(join(second,'deploy/cohabit-console.service'),'[Unit]\n# alternate candidate');
 writeFileSync(join(root,'fail-once'),'fault');
 const failed=spawnSync('bash',[installer,second],{env,encoding:'utf8'});
 assert.notEqual(failed.status,0);
 assert.equal(fs.readlinkSync(join(root,'opt/cohabit-console/current')),release);
 assert.deepEqual(readFileSync(unit),oldUnit);
 assert.equal(existsSync(previousFile)?readFileSync(previousFile,'utf8'):null,previousState);

});
