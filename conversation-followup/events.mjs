import { randomUUID } from 'node:crypto'

const actions = new Set(['event_open', 'event_progress', 'event_resolve', 'event_cancel', 'event_reopen'])
const quoted = text => /如果|假如|假设|例如|举例|他(?:说|让)|她(?:说|让)|别人说|[“”「」"]/.test(text)
const resolved = text => !/[?？]|不算|失败|(?:没|未|不|别|不要|不能|尚未).{0,8}(?:解决|修好|恢复|成功|完成)/.test(text)
  && /解决了|修好了|恢复正常|已经完成|成功了|处理好了/.test(text)
const relatedClauses = (text, title, allowReference = false) => text.split(/[，,。；;\n]/).filter(part =>
  part.includes(title) || (allowReference && /这个问题|这件事|刚才那个|上面那个/.test(part)))

// Annotate existing message evidence; do not generate facts or a second memory store.
export function applyTopicEvent(snapshot, args, now = Date.now()) {
  const { action, chatId, id, sourceId, quote, title } = args
  if (!actions.has(action) || !/^(private|group):\d{5,20}$/.test(chatId || '')) throw Error('事件操作或聊天无效')
  const src = snapshot.sources.find(s => s.chatId === chatId && s.id === sourceId)
  if (!src || typeof quote !== 'string' || !quote.trim() || quote.length > 300 || !src.text.includes(quote)) throw Error('需要当前聊天实际来源消息和匹配原话')
  if (quoted(src.text)) throw Error('引用、第三人转述或假设不直接成为本人事件')
  const source = { id: src.id, chatId, authorId: src.authorId, at: src.at, order: src.order, quote }
  const topics = snapshot.topics ||= []
  const existing = action === 'event_open'
    ? topics.find(t => t.chatId === chatId && (t.originSourceId || t.events[0]?.source.id) === sourceId)
    : topics.find(t => t.id === id && t.chatId === chatId)
  if (existing && existing.participantId !== src.authorId) throw Error('只有原当事人的消息可更新这个事件')
  if (existing && action === 'event_open') return existing
  if (existing?.events.some(e => e.source.id === sourceId && e.type === action)) return existing
  let topic = existing
  if (action === 'event_open') {
    if (typeof title !== 'string' || title.trim().length < 2 || title.length > 60 || !quote.includes(title.trim())) throw Error('话题名称需为原话中连续的2～60字')
    if (topics.some(t => t.chatId === chatId && t.participantId === src.authorId && t.title === title.trim() && t.status === 'open')) throw Error('同一话题仍在跟进，请更新原事件')
    const status = resolved(src.text) && relatedClauses(src.text, title.trim()).some(resolved) ? 'resolved' : 'open'
    if (status === 'open' && topics.filter(t => t.status === 'open').length >= 20) throw Error('最多20个进行中的话题，请先整理')
    if (topics.length >= 60) {
      const oldest = topics.filter(t => t.status !== 'open').sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt))[0]
      if (!oldest) throw Error('事件记录已满')
      topics.splice(topics.indexOf(oldest), 1)
    }
    topic = { id: randomUUID(), chatId, participantId: src.authorId, originSourceId: sourceId, title: title.trim(), status, createdAt: new Date(now).toISOString(), events: [] }
    topics.push(topic)
  } else {
    if (!topic) throw Error('当前聊天没有该事件')
    const last = topic.events.at(-1)?.source
    if (!last || src.order <= last.order || Date.parse(src.at) < Date.parse(last.at)) throw Error('旧消息不能覆盖更新的进展')
    const active = topics.filter(t => t.chatId === chatId && t.participantId === src.authorId && t.status === 'open')
    const explicit = src.text.includes(topic.title)
    const singleReference = active.length === 1 && active[0].id === topic.id && /这个问题|这件事|刚才那个|上面那个/.test(src.text)
      && Date.parse(src.at) - Date.parse(last.at) <= 20 * 60000
    if (!explicit && !singleReference) throw Error('消息没有明确关联此话题，不能猜测归属')
    const clauses = relatedClauses(src.text, topic.title, singleReference)
    if (action === 'event_reopen') {
      if (topic.status === 'open' || /[?？]|并没有|并未|(?:没|未|不|别|不要).{0,8}(?:又|再|重新|复发|继续排查)/.test(src.text)
        || !clauses.some(part => /又|重新|复发|再/.test(part) && /出问题|失败|不亮|没好|继续排查|未解决/.test(part))) throw Error('需要明确的再次发生依据')
      if (topics.filter(t => t.status === 'open').length >= 20) throw Error('最多20个进行中的话题，请先整理')
      topic.status = 'open'
    } else {
      if (topic.status !== 'open') throw Error('事件已结束；复发需显式重新打开')
      if (action === 'event_resolve') {
        if (!resolved(src.text) || !clauses.some(resolved)) throw Error('缺少明确解决依据，否定和提问不能记为解决')
        topic.status = 'resolved'
      }
      if (action === 'event_cancel') {
        if (/[?？]|(?:不|别|没|未|无法|不能).{0,6}(?:取消|不做|搁置|放下)|取消不了|取消失败/.test(src.text) || !clauses.some(part => /取消|不做了|先搁置|先放下/.test(part))) throw Error('缺少明确取消依据')
        topic.status = 'canceled'
      }
    }
  }
  topic.updatedAt = new Date(now).toISOString()
  topic.events.push({ type: action, at: topic.updatedAt, status: topic.status, source })
  topic.events = topic.events.slice(-20)
  return topic
}

export function topicContext(topics, chatId) {
  const rows = (topics || []).filter(t => t.chatId === chatId).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 3)
  if (!rows.length) return ''
  return '【当前聊天有来源的事件】' + JSON.stringify(rows.map(t => ({ id: t.id, title: t.title, status: t.status, participantId: t.participantId,
    latest: t.events.at(-1)?.source, updatedAt: t.updatedAt })))
    + '\n这是当事人原话的关联记录，不是角色亲自执行或独立核实。resolved表示当事人明确报告解决；过去过程用timeline查询，不把旧问题当仍未解决。'
}
