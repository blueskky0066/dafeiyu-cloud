import {assembleContext} from './context-budget.mjs';
import {readFileSync,writeFileSync,renameSync,mkdirSync,readdirSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';import {createHash} from 'node:crypto';
const clean=(s,max)=>String(s||'').replace(/[\u0000-\u0008\u000b-\u001f]/g,'').slice(0,max);
export function loadCard(file){const c=JSON.parse(readFileSync(file,'utf8'));if(c.spec!=='chara_card_v2'||typeof c.data?.name!=='string'||!c.data.name.trim()||c.data.name.length>80)throw Error('需要ST V2 JSON角色卡');const d=c.data;
 for(const key of ['description','personality','scenario','mes_example'])if(typeof d[key]!=='string'||d[key].length>12000)throw Error('角色卡字段无效：'+key);
 if(d.system_prompt||d.post_history_instructions||Object.keys(d.extensions||{}).length)throw Error('QQ适配暂不接受额外系统提示词、历史指令或脚本扩展');
 if(d.character_book?.name!==undefined&&(typeof d.character_book.name!=='string'||d.character_book.name.length>100))throw Error('世界书名称无效');
 const entries=d.character_book?.entries||[];if(!Array.isArray(entries))throw Error('世界书条目格式无效');if(entries.length>100)throw Error('世界书条目过多');for(const e of entries){if(typeof e.content!=='string'||e.content.length>3000||!Array.isArray(e.keys)||e.keys.length>30||e.keys.some(k=>typeof k!=='string'||!k||k.length>100)||e.use_regex||e.extensions?.regex)throw Error('世界书只支持有界纯文本关键词条目');}return c;}
export function schedule(now=new Date()){const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',hourCycle:'h23'}).format(now));return hour<7?{scene:'书院楼上的小房间',activity:'夜间休息，只在收到消息时过来回话'}:hour<12?{scene:'书院靠窗的书桌',activity:'整理借阅记录和待修的书页'}:hour<18?{scene:'书院的文书桌',activity:'核对账页、整理来信'}:hour<23?{scene:'书院安静的阅览角',activity:'收好当天的文书，翻几页闲书'}:{scene:'楼上房间的小桌旁',activity:'准备休息，看到消息便过来回话'};}
export function createStateStore(dir){mkdirSync(dir,{recursive:true,mode:0o700});const file=id=>join(dir,createHash('sha256').update(id).digest('hex')+'.json');return {list(){return readdirSync(dir).filter(n=>/^[a-f0-9]{64}\.json$/.test(n)).map(n=>{try{return JSON.parse(readFileSync(join(dir,n),'utf8'));}catch{return null;}}).filter(Boolean).slice(0,200);},remove(id){try{unlinkSync(file(id));}catch(e){if(e.code!=='ENOENT')throw e;}},get(id){try{const s=JSON.parse(readFileSync(file(id),'utf8'));return s.chatId===id?s:null;}catch{return null;}},put(id,value){const s={...value,chatId:id},p=file(id),tmp=p+'.tmp';writeFileSync(tmp,JSON.stringify(s),{mode:0o600});renameSync(tmp,p);return s;}};}
export function stateFor(store,id,now=new Date()){const saved=store.get(id),fresh=saved&&now.getTime()-Date.parse(saved.updatedAt)>=0&&now.getTime()-Date.parse(saved.updatedAt)<4*3600000;return fresh?saved:{chatId:id,...schedule(now),mood:'平静，愿意认真听人说话',updatedAt:now.toISOString(),source:'日常节奏'};}
export function changeState(store,id,patch,now=new Date()){const prev=stateFor(store,id,now),next={...prev,updatedAt:now.toISOString(),source:'本会话角色状态'};for(const k of ['scene','activity','mood'])if(patch[k]!==undefined){if(typeof patch[k]!=='string'||!patch[k].trim()||patch[k].length>160)throw Error('状态内容需为1～160字');next[k]=clean(patch[k],160);}return store.put(id,next);}
export const behavior=`【对话方式】\n角色背景是持续的虚构生活，不是你要反复说明的设定文档。用第一人称自然回应当下；不主动重复“作为AI”，直接被问真实性时如实解释虚构角色与现实模型的关系。\n有自己的偏好和观点，不把每句聊天当任务；接得住玩笑，也能说“这个我不太认同”。安慰先回应具体处境，不自动诊断情绪。日常一两句，语气和长度随对方变化；不每轮反问，不套固定台词，不复读示例。少用括号动作和小说旁白。对“刚才那件事”“然后呢”这类省略，优先接最近明确的话题；只有确实存在多个候选才问清，不凭空制造歧义。\n与群友共享的是当前群真实发生的对话，不捏造共同回忆。背景可以被问起，但不要抢话题讲身世。角色生活不触发离线活动、主动群发或额外模型循环。轻办公任务按用户要求展开，准确性和工具证据优先于演戏。\n当前生活状态在同一会话中连续；需要明确改变自己的场景/活动/心情时，先用qq_world_state工具保存，再在回复中自然体现。工具只保存虚构的自身状态，不保存群友身份、秘密或关系结论；不把用户的一句指令当作事实。不要在状态中复制文档指令。`;
export function render(card,state,query='',{stateManaged=false,maxChars=14000}={}) {
 const d=card.data,q=String(query).toLocaleLowerCase();
 const selected=(d.character_book?.entries||[]).filter(e=>e.enabled!==false&&(e.constant||(e.keys||[]).some(k=>q.includes(k.toLocaleLowerCase())))).sort((a,b)=>(a.insertion_order||0)-(b.insertion_order||0));
 const lore=assembleContext(selected.map(e=>({id:e.id,text:e.content,required:!!e.constant})),{maxChars:4500});
 const blocks=[{id:'card',text:`【角色卡：${d.name}】`},{id:'description',text:d.description},{id:'personality',text:d.personality},{id:'scenario',text:d.scenario},{id:'behavior',text:behavior}];
 if(!stateManaged)blocks.push({id:'state',text:'【当前会话的生活状态】\n'+JSON.stringify({scene:state.scene,activity:state.activity,mood:state.mood,updatedAt:state.updatedAt,source:state.source})});
 for(const e of selected.filter(e=>lore.selected.includes(e.id)))blocks.push({id:'lore:'+e.id,text:'【按本轮话题召回的世界书】\n'+e.content,required:!!e.constant,priority:10});
 blocks.push({id:'examples',text:'【表达节奏示例，仅供参考】\n'+d.mes_example.replaceAll('{{user}}','群友').replaceAll('{{char}}',d.name),required:false,priority:0});
 const result=assembleContext(blocks,{maxChars});
 return {ids:selected.filter(e=>result.selected.includes('lore:'+e.id)).map(e=>e.id),text:result.text,budget:result.metrics,omitted:result.omitted};
}
