import {realpathSync, existsSync, statSync, mkdirSync, writeFileSync, renameSync, unlinkSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// Only manage these generated drop-ins; leave administrator overrides intact.
export function syncRuntimeDropins({root=''}={}) {
 const directory=join(root,'/etc/systemd/system/cohabit-console.service.d');
 mkdirSync(directory,{recursive:true});
 const installed=[];
 for(const role of ['claude','gemini','grok']){
  // Existing local Grok binding uses Claude's NapCat directory; role identity
  // comes from the binding, not that directory name.
  const credential=`/srv/${role==='grok'?'claude':role}-qqbot/napcat/config/webui.json`;
  const logs=`/srv/${role}-qqbot/plugins-data/aurabot/chatlog`;
  const target=join(directory,`30-runtime-${role}.conf`);
  const ready=existsSync(join(root,credential))&&statSync(join(root,credential)).isFile()
   &&existsSync(join(root,logs))&&statSync(join(root,logs)).isDirectory();
  if(!ready){if(existsSync(target))unlinkSync(target);continue;}
  let groups='';
  if(role==='grok'){try{if(readFileSync(join(root,'/etc/group'),'utf8').split('\n').some(l=>l.startsWith('grok-qqbot:')))groups='SupplementaryGroups=grok-qqbot\n';}catch{}}
  const content=`[Service]\n${groups}LoadCredential=${role}-napcat-webui:${credential}\nBindReadOnlyPaths=${logs}:/run/cohabit-console/${role}-bot-data/chatlog\n`;
  writeFileSync(target+'.tmp',content,{mode:0o644});renameSync(target+'.tmp',target);installed.push(role);
 }
 return installed;
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
 if(process.getuid()!==0)throw Error('Run as root');
 console.log('Installed runtime resources:',syncRuntimeDropins().join(', ')||'primary only');
}
