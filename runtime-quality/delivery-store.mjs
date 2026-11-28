import { randomUUID, createHash } from 'node:crypto'
import { mkdirSync, writeFileSync, renameSync, readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

const ref = value => createHash('sha256').update(String(value)).digest('hex').slice(0, 24)
const validId = value => (typeof value === 'string' && /^-?\d{1,30}$/.test(value) && !/^-?0+$/.test(value)) || (Number.isSafeInteger(value) && value !== 0)
const processId = randomUUID()
const pendingIds = new Set()
const LIMIT = 500

export function createDeliveryStore({ directory, io = { mkdirSync, writeFileSync, renameSync, readFileSync, readdirSync, unlinkSync } }) {
  function save(dir, row) {
    io.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = join(dir, row.id + '.json'), tmp = file + '.' + randomUUID() + '.tmp'
    try { io.writeFileSync(tmp, JSON.stringify(row) + '\n', { mode: 0o600, flag: 'wx' }); io.renameSync(tmp, file) }
    finally { try { io.unlinkSync(tmp) } catch {} }
  }
  function list(dir) {
    try {
      return io.readdirSync(dir).filter(n => /^[a-f0-9-]{36}\.json$/.test(n)).map(name => {
        try { return { name, row: JSON.parse(io.readFileSync(join(dir, name), 'utf8')) } } catch { return null }
      }).filter(x => x?.row?.schema === 1).sort((a, b) => b.row.startedAt - a.row.startedAt)
    } catch (error) { if (error.code === 'ENOENT') return []; throw error }
  }
  function prune(dir) {
    for (const { name, row } of list(dir).slice(LIMIT)) {
      // Never prune a request still owned by this process.
      if (row.state === 'pending' && row.processId === processId && pendingIds.has(row.id)) continue
      io.unlinkSync(join(dir, name))
    }
  }
  return {
    begin({ chatId, roundId, sequence, action, kinds }) {
      const dir = directory()
      const row = { schema: 1, id: randomUUID(), processId, roundId, sequence, targetRef: ref(chatId),
        action, kinds: kinds.filter(k => ['text', 'image', 'record', 'reply', 'at', 'face', 'poke'].includes(k)),
        state: 'pending', startedAt: Date.now() }
      save(dir, row)
      pendingIds.add(row.id)
      return { dir, row }
    },
    finish(handle, patch) {
      const row = { ...handle.row, ...patch, finishedAt: Date.now() }
      try { save(handle.dir, row) } finally { pendingIds.delete(row.id) }
      try { prune(handle.dir) } catch {} // Retention failure must not turn a sent message into a send failure.
      return row
    },
    recent(limit = 50) {
      return list(directory()).slice(0, Math.max(1, Math.min(LIMIT, Number(limit) || 50))).map(({ row }) => {
        const { processId: owner, ...safe } = row
        return { ...safe, state: row.state === 'pending' && (owner !== processId || !pendingIds.has(row.id)) ? 'unknown' : row.state }
      })
    },
  }
}

// One physical send per call. Unknown transport outcomes are never replayed.
export async function trackedSend({ store, onebot, chatId, action, params, roundId = randomUUID(), sequence = 1 }) {
  let handle
  try { handle = store.begin({ chatId, action, roundId, sequence, kinds: (params.message || []).map(s => s.type) }) }
  catch { return { data: null, state: 'not_sent', category: 'receipt_storage', persisted: false } }
  let result
  try {
    const response = await onebot.call(action, params, { responseEnvelope: true })
    const envelope = response?.onebotEnvelope === true ? response : null
    const data = envelope ? envelope.data : response
    const accepted = validId(data?.message_id)
    result = { data: accepted ? data : null, state: accepted ? 'accepted' : 'unknown',
      category: accepted ? 'none' : 'missing_message_id',
      ...(accepted ? { messageId: String(data.message_id) } : {}),
      ...(envelope ? { transport: envelope.transport, status: envelope.status, retcode: envelope.retcode } : { transport: 'legacy' }) }
  } catch (error) {
    const outcome = error?.outcome
    result = { data: null, state: outcome === 'rejected' ? 'rejected' : outcome === 'not_sent' ? 'not_sent' : 'unknown',
      category: outcome === 'rejected' ? 'gateway_rejected' : outcome === 'not_sent' ? 'disconnected' : 'transport_unknown',
      ...(Number.isFinite(error?.data?.retcode) ? { retcode: error.data.retcode } : {}) }
  }
  const { data, ...metadata } = result
  try { store.finish(handle, metadata); return { ...result, receiptId: handle.row.id, persisted: true } }
  catch { return { ...result, receiptId: handle.row.id, persisted: false } }
}
