import {mkdirSync,existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
export const profileFields={values:'价值观',likes:'喜欢的东西',dislikes:'不喜欢的东西',voice:'表达习惯',boundaries:'性格边界'};
const copy=v=>structuredClone(v);
const string=(v,max,label,empty=true)=>{if(typeof v!=='string'||v.length>max||(!empty&&!v.trim()))throw Error(`${label}需要${empty?'0':'1'}～${max}字`);return v.trim();};
const fields=v=>Object.fromEntries(Object.keys(profileFields).map(k=>[k,string(v?.[k]??'',800,profileFields[k])]));
export function createLifeStore(dir){
 mkdirSync(dir,{recursive:true,mode:0o700});const file=join(dir,'life.json');
 let value={schema:1,profileVersion:1,profile:{fields:fields({}),fieldSources:{},updatedAt:null,source:null},states:[],proposals:[],history:[]};
 if(existsSync(file)){const saved=JSON.parse(readFileSync(file,'utf8'));if(!saved.profile||!saved.profile.fields||saved.schema!==1||!Number.isInteger(saved.profileVersion)||!Array.isArray(saved.states)||!Array.isArray(saved.proposals)||!Array.isArray(saved.history))throw Error('角色生活数据格式损坏，请恢复备份');fields(saved.profile?.fields);value=saved;}
 function transaction(fn){const next=copy(value),result=fn(next);const tmp=file+'.tmp';writeFileSync(tmp,JSON.stringify(next),{mode:0o600});renameSync(tmp,file);value=next;return copy(result);}
 function remember(v,kind,before,chatId,source){v.history.push({id:randomUUID(),kind,chatId:chatId||'',before:copy(before),at:new Date().toISOString(),source});v.history=v.history.slice(-30);}
 function profile(v,next,expected,note){if(expected!==v.profileVersion)throw Error('稳定设定版本已变化，请刷新后确认');const clean=fields(next),source={kind:'admin-confirmed',note:string(note,200,'确认来源',false)};remember(v,'profile',v.profile,'',source);const at=new Date().toISOString(),fieldSources={};for(const k of Object.keys(profileFields))if(clean[k])fieldSources[k]=clean[k]===v.profile.fields[k]&&v.profile.fieldSources?.[k]?v.profile.fieldSources[k]:{...source,at};v.profile={fields:clean,fieldSources,updatedAt:at,source};v.profileVersion++;return v.profile;}
 const api={
  snapshot:()=>copy(value),current:id=>copy(value.states.find(s=>s.chatId===id)||null),
  saveProfile(next,expected,note){return transaction(v=>profile(v,next,expected,note));},
  restoreProfile(id,expected){return transaction(v=>{const h=v.history.find(h=>h.id===id&&h.kind==='profile');if(!h)throw Error('稳定设定历史已过保留期限');return profile(v,h.before.fields,expected,'管理者恢复历史版本 '+id.slice(0,8));});},
  seed(chatId,old){if(api.current(chatId)||!old)return;return transaction(v=>{if(v.states.length>=100)throw Error('生活会话已达100个，请先整理');const state={chatId,version:1,scene:string(old.scene||'',160,'场景'),activity:string(old.activity||'',160,'活动'),mood:string(old.mood||'',160,'心情'),threads:[],updatedAt:Number.isFinite(Date.parse(old.updatedAt))?old.updatedAt:new Date().toISOString(),source:{kind:'legacy-world',note:'原世界状态迁移 · '+String(old.source||'来源未注明').slice(0,150)}};state.fieldSources=Object.fromEntries(['scene','activity','mood'].filter(k=>state[k]).map(k=>[k,{...state.source,at:state.updatedAt}]));v.states.push(state);return state;});},
  change(chatId,patch,expected,source){return transaction(v=>{
   const found=v.states.find(s=>s.chatId===chatId),old=found||{chatId,version:0,scene:'',activity:'',mood:'',threads:[],updatedAt:null,source:null};
   if(expected!==old.version)throw Error('生活状态版本已变化，请先查看最新状态');
   if(Object.keys(patch).some(k=>!['scene','activity','mood','threadTitle','threadId','threadStatus'].includes(k)))throw Error('只能更新自身场景、活动、心情和进行中的事情');
   const next=copy(old);next.fieldSources=next.fieldSources||{};for(const k of ['scene','activity','mood'])if(patch[k]!==undefined){next[k]=string(patch[k],160,k);next.fieldSources[k]={...copy(source),at:new Date().toISOString()};}
   if(patch.threadId||patch.threadTitle||patch.threadStatus){
    const status=patch.threadStatus||'ongoing';if(!['ongoing','done'].includes(status))throw Error('事项状态无效');
    let thread=patch.threadId?next.threads.find(t=>t.id===patch.threadId):null;
    if(patch.threadId&&!thread)throw Error('进行中的事情不存在');
    if(!thread){const title=string(patch.threadTitle,120,'事项名称',false);thread=next.threads.find(t=>t.title===title&&t.status==='ongoing');if(!thread){if(next.threads.length>=12)throw Error('最多12件事情，请先清理已完成事项');thread={id:randomUUID(),title};next.threads.push(thread);}}
    if(patch.threadTitle!==undefined)thread.title=string(patch.threadTitle,120,'事项名称',false);thread.status=status;thread.updatedAt=new Date().toISOString();thread.source={...copy(source),at:thread.updatedAt};
   }
   if(!found&&v.states.length>=100)throw Error('生活会话已达100个，请先整理');
   remember(v,'state',old,chatId,source);next.version++;next.updatedAt=new Date().toISOString();next.source=copy(source);if(found)v.states[v.states.indexOf(found)]=next;else v.states.push(next);return next;
  });},
  removeThread(chatId,threadId,expected){return transaction(v=>{const old=v.states.find(s=>s.chatId===chatId);if(!old||old.version!==expected)throw Error('生活状态版本已变化，请刷新');if(!old.threads.some(t=>t.id===threadId))throw Error('事项不存在');remember(v,'state',old,chatId,{kind:'admin-fiction',note:'管理者清理事项'});old.threads=old.threads.filter(t=>t.id!==threadId);old.version++;old.updatedAt=new Date().toISOString();old.source={kind:'admin-fiction',note:'管理者清理事项'};return old;});},
  restoreState(chatId,id,expected){return transaction(v=>{const h=v.history.find(h=>h.id===id&&h.kind==='state'&&h.chatId===chatId),old=v.states.find(s=>s.chatId===chatId);if(!h)throw Error('生活状态历史已过保留期限');if((old?.version||0)!==expected)throw Error('生活状态版本已变化，请刷新');const source={kind:'admin-fiction',note:'管理者恢复历史版本 '+id.slice(0,8)};remember(v,'state',old||h.before,chatId,source);const next={...copy(h.before),chatId,version:expected+1,updatedAt:new Date().toISOString(),source};if(old)v.states[v.states.indexOf(old)]=next;else v.states.push(next);return next;});},
  propose(chatId,field,text,reason){if(!Object.hasOwn(profileFields,field))throw Error('稳定设定类型无效');text=string(text,400,'候选设定',false);reason=string(reason,300,'提议理由',false);return transaction(v=>{const pending=v.proposals.filter(p=>p.status==='pending');if(pending.some(p=>p.field===field&&p.text===text&&p.chatId===chatId))throw Error('相同候选已在待确认列表');if(pending.length>=20)throw Error('候选已达20条，请等待管理者审阅');const p={id:randomUUID(),chatId,field,text,reason,status:'pending',createdAt:new Date().toISOString(),source:{kind:'role-proposal',note:'角色提出的虚构偏好候选，未经确认'}};v.proposals.push(p);v.proposals=v.proposals.slice(-60);return p;});},
  review(id,accept,expected,text){return transaction(v=>{const p=v.proposals.find(p=>p.id===id);if(!p||p.status!=='pending')throw Error('候选状态已变化，请刷新');if(accept){const current=v.profile.fields[p.field],addition=string(text,400,'确认设定',false);profile(v,{...v.profile.fields,[p.field]:[current,addition].filter(Boolean).join('\n')},expected,'管理者审阅角色候选 '+id.slice(0,8));}p.status=accept?'accepted':'rejected';p.reviewedAt=new Date().toISOString();return p;});},
 };
 return api;
}
export function lifeContext(profile,state,now=Date.now()){
 const confirmed=Object.entries(profile.fields).filter(([,v])=>v.trim());
 const stable=confirmed.length?'【管理者确认的稳定设定增补】\n'+JSON.stringify(Object.fromEntries(confirmed))+'\n沿用原有人格；这些增补用于保持偏好和表达的一致性，不把群友的一句话当作人格修改。发生明显冲突时不擅自融合或创造新身份。':'';
 const staleFields=state?['scene','activity','mood'].filter(k=>state[k]&&now-Date.parse(state.fieldSources?.[k]?.at||state.updatedAt)>24*3600000):[];const stale=staleFields.length>0;
 const dynamic=state?'【本会话持续的虚构生活】\n'+JSON.stringify({scene:state.scene,activity:state.activity,mood:state.mood,threads:state.threads.map(t=>({id:t.id,title:t.title,status:t.status,updatedAt:t.updatedAt,sourceKind:t.source?.kind})),updatedAt:state.updatedAt,source:state.source,stale,staleFields})+'\n这些是角色世界里的自身状态，不是现实经历或群友的事实。未完成的事情保留到明确完成或撤销，不因时间经过自动编造进度。'+(stale?'过时字段超过24小时未明确更新，只视为上次近况，不能声称现在仍在做或已经做完；其他字段更新不代表过时活动已经继续。':''):'';
 return [stable,dynamic,'【生活连续性】沿用当前角色已有背景，不套用其他角色的世界。不要主动汇报设定或每次开口报场景；只在话题相关时自然体现偏好和未完事项。明确谈及新的或改变后的自身场景、活动、心情、未完小事时，先用 qq_role_life 保存再自然回应。没有记录不等于已经发生，不编造离线进度或与群友的共同经历，不把聊天原话和他人隐私写入生活。偏好变化只能提议等待管理者确认；现实工作按事实与工具结果处理，不把它当虚构生活保存。不触发离线任务、主动群发或额外模型循环。'].filter(Boolean).join('\n\n');
}
