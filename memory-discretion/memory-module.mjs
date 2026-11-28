// 内置模块：记忆。她自己记下值得记的事、聊天时想起相关的、每天把聊天流水整理进长期记忆，还有每个人的小档案、相处经验、说话方式。
// 导出 createMemoryStore 的返回值：add / addEvent / recall / list / contextFor / topicScore / consolidate ……
// 别的模块（空间日记、B 站、翻唱）会往这里记她的经历；记忆模块关着时它们自己跳过。

import { createMemoryStore, memoryLine } from '../../features/memory.js'
import { defineTool, str } from '../../tools/tools.js'

export default {
  id: 'memory',
  name: '记忆',
  version: '1.2.0',
  description: '长期记忆：记事、想起、每日整理、小档案和相处经验',
  tab: 'mood',
  files: ['features/memory.js','features/memory-discretion.js','features/memory-retrieval.js'],
  setup(api) {
    const { hub, http } = api.core
    const memory = createMemoryStore({ dsh: api.dsh, getConfig: api.config, hub, log: api.log })

    api.context(({ chat, sessionId }) => (chat.kind === 'system' ? '' : memory.contextFor(chat, sessionId)))
    api.every(60_000, () => memory.tick(), '整理记忆')
    api.every(60_000, () => memory.warmRetrieval(), '记忆向量索引')
    void memory.warmRetrieval()
    // The prompt filter is awaited before hub updates lastText and starts generation.
    // Keep the context provider synchronous for the host systemPrompt API.
    api.on?.('prompt', async (content, info) => {
      if(info.chat.kind==='system')return
      const query=String(info.queryText ?? content.filter(c=>c.type==='text').map(c=>c.text).join('\n')).slice(-600)
      await memory.prepareRecall(query,{chatId:info.chat.chatId,about:info.speakers||[info.senderId].filter(Boolean)})
    })

    api.tool(({ chat }) => {
      if (!api.config().memory.enabled || chat.kind === 'system') return []
      const current = chat.chatId
      return [
        defineTool({
          name: 'remember',
          description: '把一件值得长期记住的事记下来（对方的名字、喜好、约定、重要的事）。一条只记一件事；日常琐事不用记；记的时候安静地记，别在回复里说「我记住了」。',
          properties: {
            text: str('要记住的事，一句话，主语写清楚'),
            about: str('这件事是关于谁的（名字），可选'),
            kind:{type:'string',enum:['fact','interaction','inference','promise','unspecified'],description:'现实明确陈述、角色互动、暂时推测、待兑现约定；不要把玩笑或一次错字当长期事实'},
            sensitivity:{type:'string',enum:['ordinary','personal','confidential'],description:'普通小事、私人信息、明确保密；关系亲近不代表允许转述'},
            sharing:{type:'string',enum:['consider','ask','never'],description:'由角色结合关系判断、先问、禁止转述；不能自行授予公开许可'},
            importance: { type: 'number', description: '0~1，约定、关系、核心喜好写高一点，随口一提写低一点，不确定写 0.5' },
          },
          required: ['text'],
          execute: async ({ text, about, importance,kind,sensitivity,sharing }) => memory.add({ text, aboutName: about || '', about: chat.kind === 'private' ? chat.userId : '', importance: importance ?? 0.5, source: 'tool', chatId: current,kind:kind||'unspecified',privacy:{level:['personal','confidential'].includes(sensitivity)?sensitivity:'ordinary',sharing:['ask','never'].includes(sharing)?sharing:'consider'} }),
        }),
        defineTool({
          name: 'recall_memory',
          description: '翻一翻记忆库：想不起对方以前说过什么、喜欢什么、约过什么时用。query 写关键词或一句话。',
          properties: { query: str('想找什么') },
          required: ['query'],
          execute: async ({ query }) => {
            const hits = await memory.recallHybrid(String(query || ''), { about: chat.userId, limit: 8, where: current + '（翻记忆）',chatId:current })
            return hits.length ? { ok: true, message: hits.map((h) => memoryLine(h.it)).join('；') } : { ok: true, message: '没有适合当前话题和场合提起的记忆；不表示遗忘，不编造，也不要以掌握别人的秘密作为话题' }
          },
        }),
      ]
    })

    api.route('/memory/retrieval', async () => ({ok:true,...memory.retrievalStatus()}))
    api.route('/memories', async (req) => ({ ok: true, items: memory.list(http.query(req).q || '').slice(0, 300), stats: memory.stats() }))
    api.route('/memory/add', async (req) => {
      const b = await http.body(req)
      return memory.add({ text: b.text, aboutName: b.aboutName || '', about: b.about || '', importance: b.importance ?? 0.6, tags: b.tags || [], source: 'panel',kind:b.kind||'unspecified',privacy:b.privacy })
    })
    api.route('/memory/update', async (req) => {
      const b = await http.body(req)
      return memory.update(b.id, b)
    })
    api.route('/memory/delete', async (req) => {
      const b = await http.body(req)
      return memory.remove(b.id)
    })
    api.route('/insights', async () => ({ ok: true, items: memory.insights(), styles: memory.styles() }))
    api.route('/memory/recalls', async () => ({ ok: true, list: memory.recalls() }))
    api.route('/memory/restore', async (req) => memory.restore((await http.body(req)).id))
    api.route('/profiles', async () => ({ ok: true, list: memory.profiles() }))
    api.route('/profiles/save', async (req) => {
      const b = await http.body(req)
      memory.setProfile(String(b.qq || ''), String(b.text || ''))
      return { ok: true, message: b.text ? '小档案已保存' : '小档案已清空' }
    })
    api.route('/profiles/rebuild', async (req) => {
      const b = await http.body(req)
      try {
        return (await memory.buildProfile(String(b.qq || ''))) ? { ok: true, message: '按记忆重写好了' } : { ok: false, message: '关于 TA 的记忆还太少（至少 3 条）' }
      } catch (error) {
        return { ok: false, message: error.message }
      }
    })
    api.route('/memory/import', async (req) => {
      const b = await http.body(req)
      try { return { ok: true, list: await memory.importCandidates(String(b.text || '').slice(0, 30000)) } } catch (error) { return { ok: false, message: error.message, list: [] } }
    })
    api.route('/memory/import/commit', async (req) => {
      const n = memory.importCommit((await http.body(req)).items || [])
      return { ok: true, message: `存进记忆库 ${n} 条` }
    })
    api.route('/style/save', async (req) => {
      const b = await http.body(req)
      memory.setStyle(String(b.key || ''), (b.list || []).map((t) => String(t).trim()).filter(Boolean))
      return { ok: true, message: '说话方式已保存' }
    })
    api.route('/insights/save', async (req) => {
      const b = await http.body(req)
      memory.setInsights(String(b.key || ''), (b.list || []).map((t) => String(t).trim()).filter(Boolean))
      return { ok: true, message: '相处经验已保存' }
    })
    api.route('/memory/extract', async (req) => {
      const b = await http.body(req)
      // 立即整理一次：连今天的也提炼（今天的聊天流水不删，写日记还要用）
      return memory.consolidate({ includeToday: b.includeToday !== false })
    })

    return memory
  },
}
