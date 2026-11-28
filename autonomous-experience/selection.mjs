import * as fs from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

const digest = value => createHash('sha256').update(value).digest('hex')
const validChat = value => /^(private|group):\d{5,20}$/.test(value || '')
const contentKey = row => row.source === 'bili' ? 'bili:' + row.bvid : row.id
const keyOf = (chatId, row) => digest(chatId + '\n' + contentKey(row))

export function relevance(title, query) {
  const normalized = String(query).trim().toLowerCase()
  if (!normalized) return 0
  const target = String(title).toLowerCase()
  if (target.includes(normalized)) return 1
  const terms = normalized.match(/[a-z0-9_]{2,}|[\p{Script=Han}]{2,}/gu) || []
  const tokens = new Set(terms.flatMap(term => /^[\p{Script=Han}]+$/u.test(term)
    ? Array.from({ length: term.length - 1 }, (_, i) => term.slice(i, i + 2)) : [term]))
  return tokens.size ? [...tokens].filter(t => target.includes(t)).length / tokens.size : 0
}

export function chooseExperiences(rows, { chatId, query, source = 'all', limit = 3, history = [], now = Date.now(), cooldownMs = 86400000 }) {
  if (!validChat(chatId) || typeof query !== 'string' || !query.trim() || query.length > 120
    || !['all', 'bili', 'heybox'].includes(source) || !Number.isInteger(limit) || limit < 1 || limit > 5) throw Error('推荐需要当前聊天和明确话题，最多5条')
  const held = new Set(history.filter(h => now - h.at < cooldownMs).map(h => h.key))
  const seen = new Set()
  return rows.filter(r => !r.stale && (source === 'all' || source === r.source)
    && (r.source === 'heybox' && r.status === 'browsed' || r.source === 'bili' && r.status === 'completed' && r.visualTimelineComplete && r.reportAvailable))
    .map(r => ({ ...r, relevance: relevance(r.title, query) }))
    .filter(r => r.relevance >= 0.25 && !held.has(keyOf(chatId, r)))
    .sort((a, b) => b.relevance - a.relevance || b.sortAt - a.sortAt)
    .filter(r => { const key = contentKey(r); if (seen.has(key)) return false; seen.add(key); return true }).slice(0, limit)
}

export function createShareHistory(directory, { io = fs, now = () => Date.now() } = {}) {
  const file = join(directory, 'shares.json')
  let failed = false
  function read() {
    if (failed) throw Error('分享记录写入失败，本次运行暂停推荐')
    try {
      if (io.statSync(file).size > 256 * 1024) throw Error('分享记录超出上限')
      const value = JSON.parse(io.readFileSync(file, 'utf8'))
      if (value.schema !== 1 || !Array.isArray(value.rows) || value.rows.length > 500
        || value.rows.some(r => !/^[a-f0-9]{64}$/.test(r.key) || !Number.isFinite(r.at) || !['accepted', 'unknown'].includes(r.state))) throw Error('分享记录无效')
      return value.rows
    } catch (error) { if (error.code === 'ENOENT') return []; throw error }
  }
  function record(event, rows) {
    if (!validChat(event.chatId) || !['accepted', 'unknown'].includes(event.state) || typeof event.text !== 'string') return
    // Exact public URLs only. Titles or generated claims are not sending evidence.
    const urls = new Set(event.text.match(/https?:\/\/[^\s<>"'，。！？；）)\]]+/gu) || [])
    const matched = rows.filter(r => urls.has(r.url))
    if (!matched.length) return
    const records = new Map(read().map(r => [r.key, r]))
    for (const row of matched) { const key = keyOf(event.chatId, row); records.set(key, { key, at: now(), state: event.state }) }
    const value = { schema: 1, rows: [...records.values()].sort((a, b) => b.at - a.at).slice(0, 500) }
    const temporary = file + '.' + randomUUID() + '.tmp'
    try {
      io.mkdirSync(directory, { recursive: true, mode: 0o700 })
      io.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 })
      io.renameSync(temporary, file)
    } catch (error) { failed = true; throw error }
    finally { try { io.unlinkSync(temporary) } catch {} }
  }
  return { read, record }
}
