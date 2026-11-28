// A derived view: the followup store remains the only source of truth.
export function projectTimeline(snapshot, { chatId, query = '', limit = 8 } = {}) {
  if (!/^(private|group):\d{5,20}$/.test(chatId || '') || typeof query !== 'string'
    || query.length > 120 || !Number.isInteger(limit) || limit < 1 || limit > 20) throw Error('时间线参数无效')
  const q = query.trim().toLowerCase()
  const topics = [...(snapshot.agreements || []).map(a=>({...a,topicKind:'agreement'})), ...(snapshot.topics || []).map(a=>({...a,topicKind:'event'}))].filter(a => a.chatId === chatId
    && (!q || String(a.title).toLowerCase().includes(q)))
    .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0)).slice(0, limit)
    .map(a => ({
      topicId: a.id, topicKind: a.topicKind, title: a.title, status: a.status, performer: a.performer,
      dueText: a.dueText, dueDate: a.dueDate, updatedAt: a.updatedAt,
      completionBasis: a.completionBasis || null,
      // Older events do not contain historical state snapshots. Never invent one.
      events: (a.events || []).slice(-20).map(e => ({
        type: e.type, recordedAt: e.at,
        source: e.source?.chatId === chatId ? {
          id: e.source.id, authorId: e.source.authorId, at: e.source.at, quote: e.source.quote,
        } : !e.source?.chatId && e.source?.kind ? { kind: e.source.kind, note: e.source.note,
          ...(e.source.kind === 'gateway-receipt' ? { state: e.source.state, receiptId: e.source.receiptId, messageId: e.source.messageId, persisted: e.source.persisted } : {}) } : null,
      })),
    }))
  return { revision: snapshot.revision, topics,
    note: '按已有约定/事件ID投影，当前状态以status为准；事件时间是记录时间，来源时间另列。历史最多20条，可能不完整；生成回复不等于网关接受，收到不等于质量验收。不推断未记录的进展。' }
}
