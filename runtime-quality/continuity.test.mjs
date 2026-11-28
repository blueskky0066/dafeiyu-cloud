import '../scripts/test-network-guard.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hubFixture } from './hub-fixture.mjs'

function deferred() { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
const incoming = (kind = 'private') => ({ self_id: '88888', kind, chatId: kind + ':12345', groupId: '12345', userId: '12345', nickname: 'fixture',
  messageId: 'new-correction', text: '更正：改成周五', stickers: [], images: [], records: [], forwards: [], mentioned: false })

test('new input during send hook cancels stale reply before any physical send', async t => {
  const entered = deferred(), gate = deferred()
  const fx = await hubFixture(t, { hooks: { message: () => true, send: async m => { entered.resolve(); await gate.promise; return m } } })
  const task = fx.hub.deliver('private:12345', '旧回答')
  await entered.promise; await fx.hub.onMessage(incoming()); gate.resolve(); await task
  assert.equal(fx.calls.length, 0); assert.equal(fx.activities.length, 0)
  assert.equal(fx.hub.quality().receipts.length, 0)
})

test('proactive send guard is checked again after send hooks; ordinary replies still send', async t => {
  const entered = deferred(), gate = deferred()
  const fx = await hubFixture(t, { hooks: { send: async m => { entered.resolve(); await gate.promise; return m } } })
  const chatId = 'private:12345'
  const stamp = fx.hub.proactiveCheckpoint(chatId)
  let enabled = true
  const proactive = fx.hub.deliver(chatId, '主动消息', {
    guard: () => enabled && fx.hub.proactiveCheckpoint(chatId) === stamp,
  })
  await entered.promise
  enabled = false
  gate.resolve()
  await proactive
  assert.equal(fx.calls.length, 0)
  await fx.hub.deliver(chatId, '正常回复')
  assert.equal(fx.calls.length, 1)
  assert.notEqual(fx.hub.proactiveCheckpoint(chatId), stamp)
})

test('in-flight accepted bubble remains evidence but later stale bubbles stop', async t => {
  const entered = deferred(), gate = deferred()
  const fx = await hubFixture(t, { hooks: { message: () => true }, call: async () => { entered.resolve(); await gate.promise; return { message_id: 77 } } })
  const task = fx.hub.deliver('private:12345', '第一条|过期第二条')
  await entered.promise; await fx.hub.onMessage(incoming()); gate.resolve(); await task
  assert.equal(fx.calls.length, 1); assert.equal(fx.hub.quality().receipts[0].state, 'accepted')
  assert.equal(fx.activities.length, 0)
})

test('unrelated group conversation does not invalidate an already generated answer', async t => {
  const entered = deferred(), gate = deferred()
  const fx = await hubFixture(t, { hooks: { groupDecide: () => ({ reply: false }), send: async m => { entered.resolve(); await gate.promise; return m } } })
  const task = fx.hub.deliver('group:12345', '正常群聊回答')
  await entered.promise; await fx.hub.onMessage(incoming('group')); gate.resolve(); await task
  assert.equal(fx.calls.length, 1); assert.equal(fx.activities.length, 1)
})

test('new input during TTS prevents voice and text fallback sends', async t => {
  const entered = deferred(), gate = deferred()
  const fx = await hubFixture(t, { config: { voice: { enabled: true } }, hooks: { message: () => true },
    tts: { speak: async () => { entered.resolve(); await gate.promise; return { file: join(fx.dir, 'voice.wav') } } } })
  writeFileSync(join(fx.dir, 'voice.wav'), 'synthetic')
  const task = fx.hub.deliver('private:12345', '旧语音回答', { wantVoice: true })
  await entered.promise; await fx.hub.onMessage(incoming()); gate.resolve(); await task
  assert.equal(fx.calls.length, 0)
})

test('chat reset or role switch invalidates a pending send hook', async t => {
  for (const change of ['reset', 'role']) {
    const entered = deferred(), gate = deferred()
    const fx = await hubFixture(t, { hooks: { send: async m => { entered.resolve(); await gate.promise; return m } } })
    const task = fx.hub.deliver('private:12345', '旧角色回答')
    await entered.promise
    if (change === 'reset') fx.hub.resetChat('private:12345'); else fx.config.botQQ = '99999'
    gate.resolve(); await task; assert.equal(fx.calls.length, 0)
  }
})

test('delivery subscriptions observe actual sends; capture and disposal never invent a share', async t => {
  const fx = await hubFixture(t), events = []
  const off = fx.hub.subscribeDeliveries(e => { events.push(e); throw Error('observer failure') })
  await fx.hub.deliver('private:12345', 'https://example.test/one')
  assert.equal(fx.calls.length, 1); assert.equal(events.length, 1); assert.equal(events[0].state, 'accepted')
  assert.equal(events[0].text, 'https://example.test/one'); assert.ok(events[0].receiptId)
  await fx.hub.capture(() => fx.hub.sendText('private:12345', 'synthetic'))
  assert.equal(events.length, 1)
  off(); await fx.hub.sendText('private:12345', '正常直接发送'); assert.equal(events.length, 1)
})

test('unknown transport outcome is observed once without claiming acceptance', async t => {
  const fx = await hubFixture(t, { call: async () => { throw Object.assign(Error('unknown'), { outcome: 'unknown' }) } }), events = []
  fx.hub.subscribeDeliveries(e => events.push(e))
  await fx.hub.sendText('private:12345', 'https://example.test/one')
  assert.equal(fx.calls.length, 1); assert.equal(events[0].state, 'unknown'); assert.equal(events[0].messageId, undefined)
})

test('turn completion retains generation input and role identity rather than adopting latest settings', async t => {
  for (const change of ['input', 'role']) {
    const fx = await hubFixture(t, { config: { dryRun: true }, hooks: { message: () => true } })
    const chat = { kind: 'private', chatId: 'private:12345', userId: '12345' }
    await fx.hub.pushToSession(chat, [{ type: 'text', text: '原问题' }], '12345')
    fx.config.dryRun = false
    fx.hub.onSessionEvent(fx.agent.session, { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '原回答' }] } } })
    if (change === 'input') await fx.hub.onMessage(incoming()); else fx.config.botQQ = '99999'
    fx.hub.onSessionEvent(fx.agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(fx.calls.filter(([action]) => action.startsWith('send_')).length, 0)
  }
})

test('direct group call reaches prompt after short merge wait, keeping source message identity', async t => {
  const scheduled = [], reached = deferred()
  const fx = await hubFixture(t, { config: { merge: { enabled: true, groupWaitSec: 5, groupMaxSec: 15 } },
    hooks: { prompt: (_, info) => { reached.resolve(info); return null } } })
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => { scheduled.push({ fn, ms }); return { unref() {} } })
  await fx.hub.onMessage({ ...incoming('group'), mentioned: true })
  assert.equal(scheduled.length, 1); assert.ok(scheduled[0].ms <= 500)
  await scheduled[0].fn()
  const info = await reached.promise
  assert.ok(info.sourceMessageIds.includes('new-correction')); assert.equal(fx.calls.filter(([action]) => action.startsWith('send_')).length, 0)
})

test('queued group input retries the local busy gate at its deadline instead of waiting forever for turn/end', async t => {
  let now = 1000000, prompts = 0
  const scheduled = []
  t.mock.method(Date, 'now', () => now)
  const fx = await hubFixture(t, { hooks: { prompt: content => { prompts++; return content } } })
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => { scheduled.push({ fn, ms }); return { unref() {} } })
  await fx.hub.onMessage(incoming('group'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(prompts, 1)
  await fx.hub.onMessage({ ...incoming('group'), messageId: 'later' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(prompts, 1); assert.equal(scheduled.length, 1)
  assert.ok(scheduled[0].ms > 0 && scheduled[0].ms <= 240000)
  now += 240001; await scheduled[0].fn()
  assert.equal(prompts, 2)
})

test('reset removes pending queue so a late busy timer cannot resurrect an old prompt', async t => {
  let prompts = 0
  const scheduled = []
  const fx = await hubFixture(t, { hooks: { prompt: content => { prompts++; return content } } })
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => { scheduled.push({ fn, ms }); return { unref() {} } })
  await fx.hub.onMessage(incoming('group')); await new Promise(resolve => setImmediate(resolve))
  await fx.hub.onMessage({ ...incoming('group'), messageId: 'later' }); await new Promise(resolve => setImmediate(resolve))
  assert.equal(prompts, 1); assert.equal(scheduled.length, 1)
  assert.equal(fx.hub.resetChat('group:12345'), true)
  await scheduled[0].fn(); assert.equal(prompts, 1)
})
