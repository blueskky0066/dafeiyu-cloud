import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFollowupStore } from './store.mjs'
import { projectTimeline } from './timeline.mjs'
import module from './index.mjs'

test('timeline preserves source and current completion through restart, without writing another fact store', t => {
  const dir = mkdtempSync(join(tmpdir(), 'timeline-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createFollowupStore(dir), chatId = 'private:12345'
  const src = store.record({ messageId: '1', chatId, userId: '12345', text: '明天帮我整理资料' })
  const a = store.propose(chatId, src.id, src.text, '整理资料', '明天', '明天帮你整理资料')
  store.reply(chatId, '明天帮你整理资料')
  const newTime = store.record({ messageId: '2', chatId, userId: '12345', text: '改到后天吧' })
  store.confirm(chatId, a.id, newTime.id, newTime.text, 'reschedule', '后天')
  store.prepare(chatId, a.id, 'https://example.test/report')
  store.reply(chatId, 'https://example.test/report')
  store.record({ messageId: '3', chatId, userId: '12345', text: '收到了' })
  const restored = createFollowupStore(dir).snapshot(), before = JSON.stringify(restored)
  const view = projectTimeline(restored, { chatId, query: '资料' })
  assert.equal(view.topics[0].status, 'done'); assert.equal(view.topics[0].dueText, '后天')
  assert.equal(view.topics[0].completionBasis, 'recipient-received')
  assert.ok(view.topics[0].events.some(e => e.source?.id === '2'))
  assert.ok(view.topics[0].events.some(e => e.type === 'delivery_reply_generated'))
  assert.equal(JSON.stringify(restored), before)
  assert.deepEqual(projectTimeline(restored, { chatId: 'group:12345' }).topics, [])
  assert.deepEqual(projectTimeline(restored, { chatId, query: '不存在' }).topics, [])
})

test('projection rejects invalid inputs and never exposes a foreign event source', () => {
  assert.throws(() => projectTimeline({}, { chatId: 'system:admin' }))
  assert.throws(() => projectTimeline({}, { chatId: 'private:12345', limit: 21 }))
  const v = projectTimeline({ agreements: [{ id: 'a', chatId: 'group:12345', events: [{ source: { chatId: 'private:12345', quote: 'secret' } }] }] }, { chatId: 'group:12345' })
  assert.doesNotMatch(JSON.stringify(v), /secret/)
})

test('timeline tool respects chat permissions, role changes and disposal', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'timeline-tool-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = { botQQ: '88888', ownerQQ: '12345', allow: { groups: [], private: [] } }
  let factory, close
  module.setup({ dataDir: () => dir, config: () => config, on() {}, route() {}, context() {}, tool: f => { factory = f }, defineTool: x => x, onDispose: f => { close = f } })
  const tool = factory({ chat: { kind: 'private', chatId: 'private:12345', userId: '12345' } })[0]
  assert.equal((await tool.execute({ action: 'timeline' })).ok, true)
  assert.deepEqual(factory({ chat: { chatId: 'private:99999' } }), [])
  config.botQQ = '99999'; assert.equal((await tool.execute({ action: 'timeline' })).ok, false)
  config.botQQ = '88888'; close(); assert.equal((await tool.execute({ action: 'timeline' })).ok, false)
})
