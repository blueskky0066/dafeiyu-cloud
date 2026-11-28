import '../scripts/test-network-guard.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createFollowupStore } from './store.mjs'
import module from './index.mjs'
import { hubFixture } from '../runtime-quality/hub-fixture.mjs'

const chatId = 'private:12345', proof = 'https://example.test/report'
function prepare(s) {
  const src = s.record({ messageId: 'request', chatId, userId: '12345', text: '帮我整理资料' })
  const a = s.propose(chatId, src.id, src.text, '整理资料', '', '我来整理资料')
  s.reply(chatId, '我来整理资料'); s.prepare(chatId, a.id, proof)
  return a
}

test('receipt joins only matching round and exact delivery text; never completes an agreement', t => {
  const dir = mkdtempSync(join(tmpdir(), 'followup-receipt-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createFollowupStore(dir), a = prepare(store), roundId = randomUUID(), receiptId = randomUUID()
  store.reply(chatId, proof, { roundId })
  const evidence = { chatId, text: proof, roundId, receiptId, state: 'accepted', messageId: '9', persisted: true }
  assert.deepEqual(store.delivery({ ...evidence, roundId: 'old' }), [])
  assert.deepEqual(store.delivery({ ...evidence, chatId: 'group:12345' }), [])
  assert.deepEqual(store.delivery({ ...evidence, text: '我已经完成了' }), [])
  assert.deepEqual(store.delivery(evidence), [a.id]); assert.deepEqual(store.delivery(evidence), [])
  const saved = createFollowupStore(dir).snapshot().agreements[0]
  assert.equal(saved.status, 'awaiting_confirmation'); assert.equal(saved.events.at(-1).source.state, 'accepted')
  assert.equal(saved.completionBasis, undefined)
  store.record({ messageId: 'ack', chatId, userId: '12345', text: '收到了' })
  assert.equal(store.snapshot().agreements[0].status, 'done')
})

test('real hub and module attach accepted receipt; generated-only simulation does not attach evidence', async t => {
  const handlers = {}, disposers = []
  const fx = await hubFixture(t, { hooks: { reply: (text, info) => { handlers.reply(text, info); return text } } })
  const dir = join(fx.dir, 'followup'), store = createFollowupStore(dir)
  prepare(store)
  const api = module.setup({ dataDir: () => dir, config: () => fx.config, core: { hub: fx.hub },
    on: (name, fn) => { handlers[name] = fn }, tool() {}, defineTool: x => x, context() {}, route() {}, onDispose: f => disposers.push(f) })
  t.after(() => disposers.forEach(f => f()))
  await fx.hub.deliver(chatId, proof)
  const a = api.snapshot().agreements[0]
  assert.equal(a.status, 'awaiting_confirmation')
  assert.equal(a.events.at(-1).type, 'delivery_gateway_result')
  assert.equal(a.events.at(-1).source.receiptId, fx.hub.quality().receipts[0].id)
  const count = a.events.length
  await fx.hub.capture(() => fx.hub.deliver(chatId, proof))
  assert.equal(api.snapshot().agreements[0].events.length, count)
})

test('unknown and rejected receipt remain distinct and cannot set done', t => {
  const dir = mkdtempSync(join(tmpdir(), 'followup-unknown-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createFollowupStore(dir); prepare(store); const roundId = randomUUID()
  store.reply(chatId, proof, { roundId })
  for (const state of ['unknown', 'rejected']) store.delivery({ chatId, text: proof, roundId, receiptId: randomUUID(), state })
  assert.deepEqual(store.snapshot().agreements[0].events.slice(-2).map(e => e.source.state), ['unknown', 'rejected'])
  assert.equal(store.snapshot().agreements[0].status, 'awaiting_confirmation')
})
