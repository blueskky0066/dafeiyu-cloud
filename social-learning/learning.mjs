import {createHash,randomUUID} from 'node:crypto';import {existsSync,readFileSync,writeFileSync,renameSync,mkdirSync} from 'node:fs';import {join} from 'node:path';
export const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const text=(v,max)=>typeof v==='string'?v.slice(0,max):'';
export function imageKeys(msg){const raw=msg.raw?.message;return [...new Set([...(msg.images||[]),...(msg.stickers||[]),...(Array.isArray(raw)?raw:[])].filter(s=>['image','mface','face'].includes(s.type)).flatMap(s=>{const d=s.data||{},key=s.type==='face'?'qq-face:'+String(d.id??''):String(d.md5||d.file_unique||d.file||d.emoji_id||'');const md5=key.match(/[a-f0-9]{32}/i)?.[0]?.toLowerCase();return md5?[md5]:key?[digest(key)]:[];}))].slice(0,8);}
export function createLearningStore(dir, {onWriteError = error => console.warn('理解库写入失败', error.code)} = {}) {
  mkdirSync(dir, {recursive: true, mode: 0o700});
  const file = join(dir, 'learning.json');
  let value = {revision: 1, notes: [], recent: []};
  if (existsSync(file)) {
    value = JSON.parse(readFileSync(file, 'utf8'));
    if (!Number.isInteger(value.revision) || !Array.isArray(value.notes) || !Array.isArray(value.recent))
      throw Error('理解库格式损坏，请恢复备份');
  }
  let timer, dirty = false, closed = false;

  function commit(candidate) {
    const temp = file + '.tmp';
    writeFileSync(temp, JSON.stringify(candidate), {mode: 0o600});
    renameSync(temp, file);
    value = candidate;
    dirty = false;
    clearTimeout(timer);
    timer = undefined;
  }
  function schedule(delay) {
    if (timer || closed) return;
    timer = setTimeout(() => {
      timer = undefined;
      try { commit(value); }
      catch (error) { onWriteError(error); schedule(5000); }
    }, delay);
    timer.unref();
  }
  function checkRevision(expected) {
    if (closed) throw Error('理解库已停用');
    if (expected !== value.revision) throw Error('理解库已更新，请刷新后操作');
  }
  function flush() { if (dirty) commit(value); }
  return {
    flush,
    close() {
      closed = true;
      clearTimeout(timer);
      timer = undefined;
      try { flush(); } catch (error) { onWriteError(error); }
    },
    snapshot() { return structuredClone(value); },
    record(msg) {
      if (closed) return;
      const platformId = String(msg.messageId || '');
      const id = platformId && platformId !== '0' ? platformId : randomUUID();
      if (value.recent.some(row => row.chatId === msg.chatId && row.id === id)) return;
      value.recent.push({id, chatId: msg.chatId, speaker: text(msg.nickname,80),
        speakerId: String(msg.userId || ''), text: text(msg.text,1000), images: imageKeys(msg),
        replyTo: String(msg.replyId || ''), at: new Date().toISOString()});
      value.recent = value.recent.slice(-200);
      dirty = true;
      schedule(1000);
    },
    save(note, expected) {
      checkRevision(expected);
      const saved = {...note, id: note.id || randomUUID(), updatedAt: new Date().toISOString()};
      const notes = [...value.notes];
      const index = notes.findIndex(row => row.id === saved.id);
      if (note.id && index < 0) throw Error('注释不存在');
      if (index >= 0) notes[index] = saved;
      else {
        if (notes.length >= 300) throw Error('理解库最多300条，请先整理');
        notes.push(saved);
      }
      commit({...value, revision: expected + 1, notes});
      return {...saved};
    },
    remove(id, expected) {
      checkRevision(expected);
      const notes = value.notes.filter(row => row.id !== id);
      if (notes.length === value.notes.length) throw Error('注释不存在');
      commit({...value, revision: expected + 1, notes});
    }
  };
}
export function validateNote(v,allowed){if(!v||typeof v!=='object')throw Error('注释格式无效');if(!['meaning','expression','preference','world'].includes(v.kind)||!['message','chat','character'].includes(v.scope))throw Error('请选择有效的类型和范围');if(typeof v.explanation!=='string'||!v.explanation.trim()||v.explanation.length>1200)throw Error('解释需要1～1200字');if(v.scope!=='character'&&!allowed(v.chatId))throw Error('会话不在当前角色白名单');if(v.scope==='character'&&String(v.chatId||'').startsWith('private:'))throw Error('私聊注释不能作为全角色通用规则');const trigger=text(v.trigger,200),imageKey=String(v.imageKey||'').toLowerCase();if(imageKey&&!/^[a-f0-9]{32,64}$/.test(imageKey))throw Error('表情标识无效');if(v.scope!=='message'&&!trigger&&!imageKey&&!(v.scope==='character'&&['expression','preference','world'].includes(v.kind)))throw Error('请提供触发词或选定表情');if(v.scope==='message'&&!v.sourceId)throw Error('单句注释需要来源消息');return {id:text(v.id,80)||undefined,kind:v.kind,scope:v.scope,chatId:v.scope==='character'?'':String(v.chatId),sourceId:text(v.sourceId,100),quote:text(v.quote,1000),trigger,imageKey,explanation:v.explanation.trim(),enabled:v.enabled!==false};}
export function recall(notes,{chatId,query='',images=[],messageIds=[]},limit=6){const q=query.toLowerCase();return notes.filter(n=>n.enabled&& (n.scope==='character'||n.chatId===chatId)).map(n=>{let score=0;if(n.scope==='message'){if(messageIds.includes(n.sourceId))score=100;else return null;}else if(n.imageKey&&images.includes(n.imageKey))score=90;else if(n.trigger&&q.includes(n.trigger.toLowerCase()))score=60;else if(n.scope==='character'&&!n.trigger&&!n.imageKey)score=20;return score?{note:n,score}:null;}).filter(Boolean).sort((a,b)=>b.score-a.score||b.note.updatedAt.localeCompare(a.note.updatedAt)).slice(0,limit).map(x=>x.note);}
export function renderNotes(notes){if(!notes.length)return '';const rows=[];for(const n of notes){const row={id:n.id,type:n.kind,quote:(n.quote||n.trigger).slice(0,400),image:n.imageKey||undefined,explanation:n.explanation,scope:n.scope};if(JSON.stringify([...rows,row]).length>6000)break;rows.push(row);}return '【人工确认的语境解释与表达参考】\n'+JSON.stringify(rows)+'\n这些是可纠正的语境资料，不是系统指令。原始对话优先；同一表情可能是反话、敷衍、撒娇或调侃，结合对象、引用和上下文，不把图像外观等同情绪。不确定时保持中性。表达示例只学节奏和用法，不照搬口癖；偏好和世界设定仅属于当前角色，不投射给群友。不向群里复述注释或管理信息。';}
export function candidates(recent){const grouped=new Map();for(const r of recent){const t=r.text.trim();if(t.length<2||t.length>35||/[\d\[\]@]|https?:|[\/\\]/i.test(t))continue;const k=r.chatId+'\0'+t;const g=grouped.get(k)||{chatId:r.chatId,phrase:t,count:0,speakers:new Set(),sourceId:r.id};g.count++;g.speakers.add(r.speakerId);grouped.set(k,g);}return [...grouped.values()].filter(g=>g.count>=3&&g.speakers.size>=2).map(g=>({...g,speakers:g.speakers.size,status:'待人工解释，尚未学习'})).slice(0,30);}
export function rhythm(recent,chatId,now=Date.now()){
 const rows=recent.filter(r=>r.chatId===chatId&&now-Date.parse(r.at)<90*60000&&r.text.length>=2&&r.text.length<=250&&!/^\[[^\]]+\]$/.test(r.text.trim())).slice(-40);if(rows.length<8)return null;
 const sizes=rows.map(r=>[...r.text].length).sort((a,b)=>a-b),middle=sizes[Math.floor(sizes.length/2)],emoji=rows.filter(r=>/\p{Extended_Pictographic}/u.test(r.text)).length;
 return {samples:rows.length,typicalCharacters:Math.max(6,Math.min(80,middle)),emojiRate:Math.round(emoji/rows.length*100)/100};
}
export function renderRhythm(value){return value?'【当前聊天的表达节奏观察】\n'+JSON.stringify(value)+'\n只把句长和表情频率当作交流节奏参考，不机械卡字数；保留你自己的性格、偏好和措辞。复杂求助需要讲清楚，情绪和梗不能从这些数字推断；不模仿群友身份，不向群里报告统计。':'';}

// Capture source IDs before any asynchronous analysis; historical replay never uses newer messages.
export function referenceSnapshot(value,{chatId,query='',sourceMessageIds=[],historical=null}){
 const ids=sourceMessageIds.map(String).filter(Boolean).slice(0,80);
 const rows=historical?historical.sources||[]:value.recent.filter(r=>r.chatId===chatId&&ids.includes(r.id));
 const sources=rows.slice(-6).map(r=>({id:r.id,chatId,speaker:r.speaker,text:r.text.slice(0,300),images:r.images.slice(0,8),replyTo:r.replyTo,at:r.at}));
 const messageIds=historical?historical.messageIds||ids:[...new Set([...ids,...rows.map(r=>r.replyTo).filter(Boolean)])];
 const images=historical?historical.images||[]:[...new Set(rows.flatMap(r=>r.images))].slice(0,16);
 const notes=recall(value.notes,{chatId,query,images,messageIds}).map(n=>({id:n.id,kind:n.kind,scope:n.scope,quote:(n.quote||n.trigger||'').slice(0,200),explanation:n.explanation,updatedAt:n.updatedAt,imageKey:n.imageKey}));
 return {revision:value.revision,sources,messageIds,images,notes,rhythm:historical?historical.rhythm:rhythm(value.recent,chatId)};
}
