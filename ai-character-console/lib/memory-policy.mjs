import {createHash} from 'node:crypto';
export const memoryKinds=['unspecified','fact','interaction','inference','promise'];
export const sensitivities=['public','ordinary','personal','confidential'];
export const sharingModes=['consider','ask','never','allow'];
const credential=/-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----|\b(?:sk-[a-zA-Z0-9_-]{16,}|gh[pous]_[A-Za-z0-9]{20,})\b|(?:密码|口令|密钥|验证码|私钥|api\s*key|access[_ -]?token)\s*(?:是|为|[:：=])\s*[a-zA-Z0-9_+\/-]{5,}/i;
const secret=/(?:不要|不能|别|不许).{0,8}(?:告诉别人|告诉其他人|公开|外传|转述)|只告诉你|替我保密/;
const personal=/病历|确诊|患有|工资|薪水|欠款|住址|身份证|手机号|家庭矛盾|出轨/;
export function memoryFingerprint(m){return createHash('sha256').update(JSON.stringify([m.id,m.text,m.about||'',m.aboutName||'',m.tags||[],m.importance??.5,m.kind||'unspecified',m.privacy||null])).digest('hex');}
export function validatePrivacy(v){if(!v||typeof v!=='object'||Array.isArray(v)||!sensitivities.includes(v.level)||!sharingModes.includes(v.sharing))throw Error('记忆私密程度或转述方式无效');return {level:v.level,sharing:v.sharing};}
export function policyFor(m,audience){
 const text=String(m.text||''),p=m.privacy||{},origins=[...new Set([m.chatId,...(m.originChats||[])].filter(x=>typeof x==='string'&&/^(private|group):\d+$/.test(x)))];
 const inOrigin=origins.includes(audience),isPrivate=String(audience||'').startsWith('private:');
 let level=sensitivities.includes(p.level)?p.level:'ordinary',sharing=sharingModes.includes(p.sharing)?p.sharing:'consider';
 const credentials=credential.test(text);if(personal.test(text)&&!sensitivities.includes(p.level)&&origins.some(x=>x.startsWith('private:')))level='personal';if(secret.test(text)||credentials){level='confidential';sharing='never';}
 const ownerPrivate=inOrigin&&isPrivate;
 let allowed=true,reason='可由角色结合当事人意愿、关系依据、内容和在场范围判断；普通不敏感趣事可以自然概括，不等于应主动八卦';
 if(credentials&&!ownerPrivate){allowed=false;reason='账号凭据不提供给其他场景';}
 else if((sharing==='never'||level==='confidential')&&!inOrigin){allowed=false;reason='明确保密，不因熟悉或亲近而放宽';}
 else if(level==='personal'&&!inOrigin&&sharing!=='allow'){allowed=false;reason='私人信息转述前需当事人明确许可';}
 else if(sharing==='ask'&&!inOrigin){allowed=false;reason='当事人要求先询问许可';}
 else if(inOrigin){reason='可在原交谈场景使用；这不构成向其他人转述的许可';}
 else if(sharing==='allow'){reason='管理者明确允许转述；仍需相关、得体并考虑全部在场者';}
 return {allowed,level,sharing,reason,origin:origins.some(x=>x.startsWith('private:'))?'包含私聊来源':origins.length?'群聊来源':'来源未细分',inOrigin,kind:memoryKinds.includes(m.kind)?m.kind:'unspecified',audience:String(audience||'')};
}
export function visibleMemories(items,audience){return items.flatMap(m=>{const p=policyFor(m,audience);return p.allowed?[{...m,_disclosure:p}]:[];});}
export const discretionContext=`【共同记忆与转述分寸】你在不同聊天里仍是同一个角色，记得不代表适合告诉眼前的人。依据每条记忆的来源、私密程度、当事人意愿、实际关系依据和全部在场者决定是否使用。普通不敏感趣事可以自然概括，不必每次请示；不要为了表现熟悉而主动搬运私聊原话。没有关系证据就承认不确定，不能自创亲密度，与你熟也不代表获准讨论第三人的私事。群聊面向全体成员，不能只考虑被你回应的人。明确保密、要求先问、账号凭据和私人敏感事项遵守所附边界，亲近不等于授权。不把“我知道秘密但不告诉你”当噱头，不暴露被过滤条目的内容或存在。角色互动属于共同虚构情境；暂时推测和未分类旧记录不是已确认的现实事实。当前明确纠正优先于旧印象，不把一次错字、拆句、玩笑直接概括成稳定习惯。`;
