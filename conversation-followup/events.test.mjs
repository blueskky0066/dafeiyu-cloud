import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createFollowupStore, followupContext } from './store.mjs'
import { projectTimeline } from './timeline.mjs'
import module from './index.mjs'

const chatId = 'private:12345'
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'event-topics-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createFollowupStore(dir); let seq = 0
  const source = (text, author = '12345', chat = chatId, time) => store.record({ messageId: String(++seq), chatId: chat, userId: author, text, time })
  const event = (action, src, extra = {}) => store.topic({ action, chatId: src.chatId, sourceId: src.id, quote: src.text, ...extra })
  return { dir, store, source, event }
}

test('ordinary problem progresses, resolves and reopens with original message evidence after restart', t => {
  const f = fixture(t), start = f.source('LED接触不良，暂时没找到原因')
  const topic = f.event('event_open', start, { title: 'LED' })
  f.event('event_progress', f.source('LED已经换线，准备再检查'), { id: topic.id })
  f.event('event_resolve', f.source('LED换线后解决了'), { id: topic.id })
  const saved = createFollowupStore(f.dir).snapshot()
  assert.equal(saved.topics[0].status, 'resolved'); assert.equal(saved.topics[0].events.length, 3)
  const view = projectTimeline(saved, { chatId, query: 'LED' })
  assert.equal(view.topics[0].topicKind, 'event'); assert.equal(view.topics[0].events.at(-1).source.quote, 'LED换线后解决了')
  assert.match(followupContext(f.store.contextData(), { chatId }), /"status":"resolved"/)
  assert.doesNotMatch(followupContext(f.store.contextData(), { chatId: 'group:12345' }), /LED/)
  f.event('event_reopen', f.source('LED又不亮了'), { id: topic.id }); assert.equal(f.store.snapshot().topics[0].status, 'open')
})

test('negative, quoted, hypothetical and unrelated completion cannot resolve a topic', t => {
  const f = fixture(t), a = f.event('event_open', f.source('串口有问题'), { title: '串口' })
  for (const text of ['串口还没解决', '串口解决了吗？', '如果串口解决了就好了', '他说串口解决了', '串口没有恢复正常', '晚饭已经完成', '串口还在检查，LED解决了']) {
    const before = f.store.snapshot().topics
    assert.throws(() => f.event('event_resolve', f.source(text), { id: a.id }), text)
    assert.deepEqual(f.store.snapshot().topics, before)
  }
})

test('terminal actions need the same topic clause; reopening cannot be a question or negated', t => {
  const f = fixture(t), a = f.event('event_open', f.source('LED还在检查，串口解决了'), { title: 'LED' })
  assert.equal(a.status, 'open')
  for (const text of ['LED继续检查，串口不做了', 'LED不要取消', 'LED取消吗？', 'LED取消不了', 'LED不要先搁置']) {
    assert.throws(() => f.event('event_cancel', f.source(text), { id: a.id }))
  }
  f.event('event_cancel', f.source('LED先搁置'), { id: a.id })
  for (const text of ['LED又不亮了吗？', 'LED没有再出问题', 'LED不再出问题', 'LED仍然正常，串口又失败了']) {
    assert.throws(() => f.event('event_reopen', f.source(text), { id: a.id }))
  }
  assert.equal(f.store.snapshot().topics[0].status, 'canceled')
  f.event('event_reopen', f.source('LED重新继续排查'), { id: a.id })
  assert.equal(f.store.snapshot().topics[0].status, 'open')
})

test('retention preserves active topics, caps histories and keeps initial-source idempotency', t => {
  const f = fixture(t), src = f.source('LED检查中'), a = f.event('event_open', src, { title: 'LED' })
  for (let n = 0; n < 25; n++) f.event('event_progress', f.source(`LED检查进展${n}`), { id: a.id })
  assert.equal(f.store.snapshot().topics[0].events.length, 20)
  assert.equal(f.event('event_open', src, { title: 'LED' }).id, a.id)
  assert.equal(f.store.snapshot().topics.length, 1)
  for (let n = 0; n < 65; n++) f.event('event_open', f.source(`事项${n}已经完成`), { title: `事项${n}` })
  assert.equal(f.store.snapshot().topics.length, 60)
  assert.ok(f.store.snapshot().topics.some(row => row.id === a.id && row.status === 'open'))
  for (let n = 0; n < 19; n++) f.event('event_open', f.source(`问题${n}检查中`), { title: `问题${n}` })
  const before = f.store.snapshot().topics
  assert.throws(() => f.event('event_open', f.source('容量问题检查中'), { title: '容量问题' }), /20/)
  assert.deepEqual(f.store.snapshot().topics, before)
})

test('only one recent topic may use an explicit this-problem reference; multiple topics stay ambiguous', t => {
  const f = fixture(t), a = f.event('event_open', f.source('串口有问题'), { title: '串口' })
  f.event('event_resolve', f.source('这个问题解决了'), { id: a.id })
  const b = f.event('event_open', f.source('LED不亮'), { title: 'LED' })
  f.event('event_open', f.source('电机不转'), { title: '电机' })
  assert.throws(() => f.event('event_resolve', f.source('这个问题解决了'), { id: b.id }), /猜测归属/)
})

test('foreign chat, another speaker, old message and forged source cannot update current state', t => {
  const f = fixture(t), old = f.source('LED解决了'), a = f.event('event_open', f.source('LED不亮'), { title: 'LED' })
  assert.throws(() => f.event('event_resolve', old, { id: a.id }), /旧消息/)
  assert.throws(() => f.event('event_resolve', f.source('LED解决了', '99999'), { id: a.id }), /当事人/)
  assert.throws(() => f.event('event_resolve', f.source('LED解决了', '12345', 'group:12345'), { id: a.id }))
  assert.throws(() => f.store.topic({ action: 'event_resolve', chatId, id: a.id, sourceId: 'fake', quote: 'LED解决了' }))
  assert.equal(f.store.snapshot().topics[0].status, 'open')
})

test('idempotent evidence, already-resolved first mention and failed disk commit preserve semantics', t => {
  const f = fixture(t), src = f.source('串口问题已经解决了'), a = f.event('event_open', src, { title: '串口' })
  assert.equal(a.status, 'resolved')
  const rev = f.store.snapshot().revision
  assert.equal(f.event('event_open', src, { title: '串口' }).id, a.id)
  assert.equal(f.store.snapshot().revision, rev)
  const progress = f.source('LED不亮'), before = readFileSync(join(f.dir, 'followup.json'))
  mkdirSync(join(f.dir, 'followup.json.tmp'))
  assert.throws(() => f.event('event_open', progress, { title: 'LED' }))
  assert.equal(f.store.snapshot().topics.length, 1)
  assert.deepEqual(readFileSync(join(f.dir, 'followup.json')), before)
})

test('module tools create ordinary events, project them and stop after permissions change', async t => {
  const f = fixture(t), hooks = {}, cfg = { botQQ: '88888', ownerQQ: '12345', allow: { groups: [], private: [] } }
  let factory, context, dispose
  module.setup({ dataDir: () => f.dir, config: () => cfg, on: (k, v) => { hooks[k] = v }, tool: v => { factory = v }, context: v => { context = v },
    route() {}, defineTool: v => v, onDispose: v => { dispose = v } })
  const chat = { kind: 'private', chatId, userId: '12345' }, tool = factory({ chat })[0]
  hooks.message({ chatId, userId: '12345', messageId: 'actual', text: 'LED不亮' })
  assert.equal((await tool.execute({ action: 'event_open', sourceId: 'actual', quote: 'LED不亮', title: 'LED' })).ok, true)
  assert.match(context({ chat }), /LED/)
  assert.match((await tool.execute({ action: 'timeline' })).message, /"topicKind":"event"/)
  cfg.ownerQQ = '99999'; assert.equal((await tool.execute({ action: 'timeline' })).ok, false)
  dispose()
})
