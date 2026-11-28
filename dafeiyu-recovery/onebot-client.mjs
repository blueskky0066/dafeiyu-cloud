// OneBot v11 客户端：HTTP 调接口，WS（Universal）收事件，断线自动重连。
// 只依赖 Node 自带的 fetch / WebSocket。

const RECONNECT_MIN = 2000
const RECONNECT_MAX = 30000
// Only side-effect-free actions can be replayed after an ambiguous HTTP failure.
const RETRYABLE_READS = new Set([
  'get_login_info', 'get_status', 'get_version_info', 'get_msg', 'get_forward_msg',
  'get_friend_list', 'get_stranger_info', 'get_group_list', 'get_group_info',
  'get_group_member_info', 'get_group_member_list', 'get_group_honor_info',
  'get_group_root_files', 'get_group_files_by_folder', 'get_group_file_url',
  'get_group_file_system_info', 'get_image', 'get_record', 'can_send_image', 'can_send_record',
])

export class OneBotError extends Error {
  constructor(action, data, outcome = 'rejected') {
    super(`${action} 失败：${data?.message || data?.wording || data?.retcode || '未知错误'}`)
    this.action = action
    this.data = data
    this.outcome = outcome
  }
}

/**
 * @param {object} o
 * @param {() => {httpUrl:string, wsUrl:string, httpToken:string, wsToken:string}} o.endpoint 每次连接时现取
 * @param {(event: object) => void} o.onEvent
 * @param {(state: string, detail?: string) => void} [o.onState]
 * @param {{info:Function, warn:Function, debug:Function}} o.log
 */
export function createOneBotClient({ endpoint, onEvent, onState, log, connectTimeoutMs = 10000, reconnectMinMs = RECONNECT_MIN, reconnectMaxMs = RECONNECT_MAX }) {
  let ws = null
  let stopped = true
  let timer = null
  let handshakeTimer = null
  let backoff = reconnectMinMs
  let state = 'stopped'
  let echoSeq = 0
  const pending = new Map()

  const setState = (s, detail) => {
    if (state === s) return
    state = s
    try { onState?.(s, detail) } catch (error) {}
  }

  function unwrap(action, packet, transport, responseEnvelope) {
    if (!packet || typeof packet !== 'object' || Array.isArray(packet)) throw new OneBotError(action, { message: '网关响应格式错误' }, 'unknown')
    const { status, retcode } = packet
    // Async acceptance is not rejection. Conflicting or malformed fields cannot
    // establish that a write was rejected either; callers must not replay it.
    if (status === 'async' || retcode === 1
      || (retcode !== undefined && !Number.isInteger(retcode))
      || (status !== undefined && status !== 'ok' && status !== 'failed')
      || (status === 'ok' && retcode !== undefined && retcode !== 0)
      || (status === 'failed' && retcode === 0)) {
      throw new OneBotError(action, { message: '网关响应状态不确定' }, 'unknown')
    }
    if (status === 'failed' || (retcode !== undefined && retcode !== 0)) throw new OneBotError(action, packet)
    if (packet.status !== 'ok' && packet.retcode !== 0) throw new OneBotError(action, { message: '网关响应缺少成功状态' }, 'unknown')
    return responseEnvelope ? { onebotEnvelope: true, transport, status: packet.status ?? null, retcode: packet.retcode ?? null, data: packet.data } : packet.data
  }

  async function call(action, params = {}, { timeoutMs = 30000, responseEnvelope = false } = {}) {
    const ep = endpoint()
    if (ep.httpUrl) {
      const ctrl = new AbortController()
      const t = setTimeout(() => ctrl.abort(), timeoutMs)
      try {
        const headers = { 'content-type': 'application/json' }
        if (ep.httpToken) headers.authorization = `Bearer ${ep.httpToken}`
        const r = await fetch(`${ep.httpUrl.replace(/\/+$/, '')}/${action}`, {
          method: 'POST', headers, body: JSON.stringify(params), signal: ctrl.signal,
        })
        const j = await r.json().catch(() => { throw new OneBotError(action, { message: '网关响应无法解析' }, 'unknown') })
        if (r.ok === false) throw new OneBotError(action, { message: `HTTP ${r.status}` }, 'unknown')
        return unwrap(action, j, 'http', responseEnvelope)
      } catch (error) {
        if (error instanceof OneBotError) throw error
        if (ws && ws.readyState === 1 && RETRYABLE_READS.has(action)) return callWs(action, params, timeoutMs, responseEnvelope)
        const detail = error.name === 'AbortError' ? '超时' : error.message
        throw new OneBotError(action, { message: RETRYABLE_READS.has(action) ? detail : `请求结果不确定，未自动重试：${detail}` }, 'unknown')
      } finally {
        clearTimeout(t)
      }
    }
    return callWs(action, params, timeoutMs, responseEnvelope)
  }

  function callWs(action, params, timeoutMs, responseEnvelope) {
    if (!ws || ws.readyState !== 1) return Promise.reject(new OneBotError(action, { message: '没连上 QQ 网关' }, 'not_sent'))
    const echo = `ab-${Date.now()}-${++echoSeq}`
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        pending.delete(echo)
        reject(new OneBotError(action, { message: '超时' }, 'unknown'))
      }, timeoutMs)
      pending.set(echo, { resolve, reject, t, action, responseEnvelope })
      try { ws.send(JSON.stringify({ action, params, echo })) }
      catch { clearTimeout(t); pending.delete(echo); reject(new OneBotError(action, { message: '发送时连接异常' }, 'unknown')) }
    })
  }

  function connect() {
    if (stopped || (ws && ws.readyState < 2)) return
    const ep = endpoint()
    if (!ep.wsUrl) {
      setState('unconfigured', '没有 WS 地址')
      schedule()
      return
    }
    setState('connecting')
    let url = ep.wsUrl
    if (ep.wsToken) url += (url.includes('?') ? '&' : '?') + 'access_token=' + encodeURIComponent(ep.wsToken)
    let sock
    try {
      sock = new WebSocket(url)
    } catch (error) {
      log.warn('WS 连接失败：', error.message)
      schedule()
      return
    }
    ws = sock
    const failed = (detail) => {
      if (ws !== sock) return
      clearTimeout(handshakeTimer)
      ws = null
      for (const [k, p] of pending) {
        clearTimeout(p.t)
        p.reject(new OneBotError(p.action, { message: '连接断开' }, 'unknown'))
        pending.delete(k)
      }
      try { sock.close() } catch (error) {}
      if (!stopped) { setState('disconnected', detail); schedule() }
    }
    handshakeTimer = setTimeout(() => failed('WS 握手超时'), connectTimeoutMs)
    sock.onopen = () => {
      if (ws !== sock || stopped) { try { sock.close() } catch (error) {}; return }
      clearTimeout(handshakeTimer)
      backoff = reconnectMinMs
      setState('connected')
      log.info('已连上 QQ 网关（WS）')
    }
    sock.onmessage = (ev) => {
      if (ws !== sock || stopped) return
      let data
      try { data = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')) } catch (error) { return }
      if (data && data.echo && pending.has(data.echo)) {
        const p = pending.get(data.echo)
        pending.delete(data.echo)
        clearTimeout(p.t)
        try { p.resolve(unwrap(p.action, data, 'ws', p.responseEnvelope)) }
        catch (error) { p.reject(error) }
        return
      }
      if (data && data.post_type) {
        try { onEvent(data) } catch (error) { log.warn('处理事件出错：', error.message) }
      }
    }
    sock.onclose = (ev) => failed(`code ${ev?.code ?? ''}`)
    sock.onerror = () => failed('WS 连接错误')
  }

  function schedule() {
    clearTimeout(timer)
    if (stopped) return
    timer = setTimeout(connect, backoff)
    backoff = Math.min(reconnectMaxMs, backoff * 2)
  }

  return {
    call,
    start() {
      if (!stopped) return
      stopped = false
      backoff = reconnectMinMs
      connect()
    },
    stop() {
      stopped = true
      clearTimeout(timer)
      clearTimeout(handshakeTimer)
      setState('stopped')
      const previous = ws
      ws = null
      for (const [k, p] of pending) { clearTimeout(p.t); p.reject(new OneBotError(p.action, { message: '连接已停止' }, 'unknown')); pending.delete(k) }
      try { previous?.close() } catch (error) {}
    },
    restart() {
      this.stop()
      this.start()
    },
    get state() {
      return state
    },
  }
}
