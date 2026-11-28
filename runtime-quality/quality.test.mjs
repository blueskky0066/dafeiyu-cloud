import '../scripts/test-network-guard.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { createDeliveryStore, trackedSend } from './delivery-store.mjs'
import { assembleContext } from './context-budget.mjs'
import { hubFixture } from './hub-fixture.mjs'
import { loadCard, render, behavior } from '../claude-world/world.mjs'
import qualityModule from './index.mjs'
import * as realFs from 'node:fs'

function storeFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'quality-receipts-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, store: createDeliveryStore({ directory: () => dir }) }
}
const sendArgs = store => ({ store, chatId: 'private:12345', action: 'send_private_msg', roundId: 'fixture-round', sequence: 1,
  params: { message: [{ type: 'text', data: { text: 'PRIVATE_BODY_DO_NOT_PERSIST' } }] } })

test('whole blocks retain negation, required facts and source order, report overflow', () => {
  const blocks = [{ id: 'rules', text: '不要透露私聊内容。' }, { id: 'large', text: 'x'.repeat(300), required: false },
    { id: 'correction', text: '不是A，是B。' }, { id: 'small', text: '相关资料', required: false }]
  const r = assembleContext(blocks, { maxChars: 40 })
  assert.equal(r.text, '不要透露私聊内容。\n\n不是A，是B。\n\n相关资料')
  assert.deepEqual(r.omitted, ['large'])
  const over = assembleContext(blocks, { maxChars: 3 })
  assert.equal(over.metrics.requiredOverflow, true)
  assert.ok(over.text.includes('不是A，是B。'))
  assert.equal(assembleContext(blocks, { maxChars: 3, enabled: false }).omitted.length, 0)
})

test('actual world render preserves full rules and current state with a long character card', () => {
  const card = loadCard(new URL('../claude-world/character.json', import.meta.url))
  card.data.description = '角色背景。'.repeat(3000)
  const state = { scene: '现在的场景', activity: '已完成，不要继续旧任务', mood: '平静', updatedAt: '2026-11-08', source: 'fixture' }
  const r = render(card, state, '修院')
  assert.ok(r.text.includes(behavior))
  assert.ok(r.text.includes(state.activity))
  assert.equal(r.budget.requiredOverflow, true)
  assert.ok(!r.text.endsWith('\ud83d'))
})

test('persistent receipts contain correlation and accepted id, never text/credentials/target', async t => {
  const { dir, store } = storeFixture(t)
  const result = await trackedSend({ ...sendArgs(store), onebot: { call: async () => ({ onebotEnvelope: true, transport: 'ws', status: 'ok', retcode: 0, data: { message_id: 77, secret: 'TOKEN' } }) } })
  assert.equal(result.state, 'accepted')
  const raw = readFileSync(join(dir, readdirSync(dir)[0]), 'utf8')
  assert.doesNotMatch(raw, /PRIVATE_BODY|TOKEN|private:12345/)
  const row = createDeliveryStore({ directory: () => dir }).recent()[0]
  assert.equal(row.messageId, '77'); assert.equal(row.retcode, 0); assert.equal(row.roundId, 'fixture-round')
  assert.equal(statSync(join(dir, row.id + '.json')).mode & 0o777, 0o600)
})

for (const [label, error, state] of [
  ['explicit rejection', { outcome: 'rejected', data: { retcode: 100 } }, 'rejected'],
  ['timeout', Error('timeout PRIVATE_BODY'), 'unknown'],
  ['no socket', { outcome: 'not_sent' }, 'not_sent'],
]) test(`send ${label} is ${state} and never retried`, async t => {
  const { store } = storeFixture(t); let calls = 0
  const result = await trackedSend({ ...sendArgs(store), onebot: { call: async () => { calls++; throw error } } })
  assert.equal(result.state, state); assert.equal(calls, 1); assert.equal(store.recent()[0].state, state)
})

for (const id of [undefined, null, {}, '', 'bogus', 0, '0']) test(`missing or invalid message id ${JSON.stringify(id)} cannot be accepted`, async t => {
  const { store } = storeFixture(t)
  assert.equal((await trackedSend({ ...sendArgs(store), onebot: { call: async () => ({ message_id: id }) } })).state, 'unknown')
})

test('pre-send storage failure prevents network; post-send failure retains pending without replay', async t => {
  let calls = 0
  const onebot = { call: async () => { calls++; return { message_id: 88 } } }
  const pre = await trackedSend({ ...sendArgs({ begin() { throw Error('disk') } }), onebot })
  assert.equal(pre.state, 'not_sent'); assert.equal(calls, 0)
  const { store } = storeFixture(t)
  const post = await trackedSend({ ...sendArgs({ begin: store.begin, finish() { throw Error('disk') } }), onebot })
  assert.equal(post.state, 'accepted'); assert.equal(post.persisted, false); assert.equal(calls, 1)
  assert.equal(store.recent()[0].state, 'pending')
})

test('fresh process projects unfinished intent as unknown, does not resubmit', t => {
  const { dir, store } = storeFixture(t)
  store.begin({ chatId: 'private:12345', roundId: 'cold', sequence: 1, action: 'send_private_msg', kinds: ['text'] })
  const moduleUrl = new URL('./delivery-store.mjs', import.meta.url).href
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `import {createDeliveryStore} from ${JSON.stringify(moduleUrl)}; console.log(JSON.stringify(createDeliveryStore({directory:()=>process.argv[1]}).recent()))`, dir], { encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
  assert.equal(JSON.parse(child.stdout)[0].state, 'unknown')
})

test('real terminal rename failure is reported unknown immediately and preserves on-disk intent', async t => {
  const { dir } = storeFixture(t); let renames = 0
  const store = createDeliveryStore({ directory: () => dir, io: { ...realFs, renameSync(...args) { if (++renames === 2) throw Error('disk failure'); return realFs.renameSync(...args) } } })
  const r = await trackedSend({ ...sendArgs(store), onebot: { call: async () => ({ message_id: 18 }) } })
  assert.equal(r.state, 'accepted'); assert.equal(r.persisted, false)
  assert.equal(store.recent()[0].state, 'unknown')
  assert.equal(JSON.parse(readFileSync(join(dir, r.receiptId + '.json'))).state, 'pending')
  assert.ok(readdirSync(dir).every(n => n.endsWith('.json')))
})

test('bounded receipt retention tolerates corrupt old files and keeps recent results', async t => {
  const { dir, store } = storeFixture(t)
  writeFileSync(join(dir, '00000000-0000-0000-0000-000000000000.json'), 'broken')
  for (let i = 0; i < 503; i++) {
    const handle = store.begin({ chatId: 'private:12345', roundId: 'retention', sequence: i, action: 'send_private_msg', kinds: [] })
    store.finish(handle, { state: 'accepted', messageId: String(i + 1) })
  }
  assert.equal(store.recent(1000).length, 500)
})

test('concurrent sends have independent ids and captured storage identity', async t => {
  const { dir } = storeFixture(t); let current = join(dir, 'a'), release
  const store = createDeliveryStore({ directory: () => current })
  const pending = trackedSend({ ...sendArgs(store), onebot: { call: () => new Promise(r => { release = r }) } })
  current = join(dir, 'b')
  await trackedSend({ ...sendArgs(store), onebot: { call: async () => ({ message_id: 2 }) } })
  release({ message_id: 1 }); await pending
  assert.equal(store.recent()[0].messageId, '2'); current = join(dir, 'a'); assert.equal(store.recent()[0].messageId, '1')
})

test('real hub partial bubbles record actual outcomes without whole-turn delivered activity', async t => {
  let n = 0
  const { hub, activities, calls } = await hubFixture(t, { call: async () => { if (++n === 2) throw Error('timeout'); return { message_id: n } } })
  await hub.deliver('private:12345', 'first|second|third')
  const rows = hub.quality().receipts
  assert.equal(calls.length, 3); assert.equal(rows.length, 3); assert.equal(new Set(rows.map(r => r.roundId)).size, 1)
  assert.deepEqual(rows.map(r => r.sequence).sort(), [1, 2, 3])
  assert.equal(rows.filter(r => r.state === 'accepted').length, 2)
  assert.equal(activities.length, 0); assert.equal(hub.stats().sent, 2)
})

test('real hub successful delivery keeps existing outward activity; capture and dry-run never write receipts', async t => {
  const { hub, config, calls, activities } = await hubFixture(t)
  await hub.deliver('private:12345', 'hello')
  assert.equal(activities.length, 1); assert.equal(activities[0].delivery.accepted, 1)
  config.dryRun = true; await hub.sendText('private:12345', 'dry')
  await hub.capture(() => hub.sendText('private:12345', 'capture'))
  assert.equal(calls.length, 1); assert.equal(hub.quality().receipts.length, 1)
})

test('concurrent hub rounds never mix their bubbles; filtered item is not declared delivered', async t => {
  const { hub, activities } = await hubFixture(t, { hooks: { send: async message => message[0].data.text === 'filter' ? null : message } })
  await Promise.all([hub.deliver('private:12345', 'a|b'), hub.deliver('group:67890', 'c|d')])
  const rows = hub.quality().receipts, groups = Map.groupBy(rows, r => r.roundId)
  assert.equal(groups.size, 2)
  for (const group of groups.values()) { assert.equal(new Set(group.map(r => r.targetRef)).size, 1); assert.deepEqual(group.map(r => r.sequence).sort(), [1, 2]) }
  const before = activities.length
  await hub.deliver('private:12345', 'accepted|filter')
  assert.equal(activities.length, before)
})

test('read-only quality module exposes only its bound hub and identifies unpatched hosts', async () => {
  const routes = {}
  qualityModule.setup({ route: (path, fn) => { routes[path] = fn }, core: { hub: { quality: () => ({ receipts: ['own-role-only'] }) } } })
  assert.deepEqual((await routes['/status']({ method: 'GET' })).receipts, ['own-role-only'])
  assert.equal((await routes['/status']({ method: 'POST' })).ok, false)
  qualityModule.setup({ route: (path, fn) => { routes[path] = fn }, core: { hub: {} } })
  assert.equal((await routes['/status']({ method: 'GET' })).ok, false)
})

test('real hub rechecks enabled after async hook and preserves force command behavior', async t => {
  let config
  const fx = await hubFixture(t, { hooks: { send: async m => { config.enabled = false; return m } } }); config = fx.config
  await fx.hub.sendText('private:12345', 'stopped'); assert.equal(fx.calls.length, 0)
  await fx.hub.sendSegments('private:12345', [{ type: 'text', data: { text: 'admin' } }], 'fixture', { force: true })
  assert.equal(fx.calls.length, 1)
})

test('unknown voice outcome never sends a second text; synthesis failure still falls back', async t => {
  const { hub, dir, calls } = await hubFixture(t, { config: { voice: { enabled: true } }, call: async () => { throw Error('timeout') },
    tts: { speak: async () => ({ file: join(dir, 'fixture.wav'), engine: 'fixture' }) } })
  writeFileSync(join(dir, 'fixture.wav'), 'synthetic')
  await hub.sendVoice('private:12345', 'voice'); assert.equal(calls.length, 1); assert.equal(hub.quality().receipts[0].state, 'unknown')
  const second = await hubFixture(t, { tts: { speak: async () => { throw Error('synthesis') } } })
  await second.hub.sendVoice('private:12345', 'fallback'); assert.equal(second.calls.length, 1); assert.equal(second.calls[0][1].message[0].type, 'text')
})

test('real hub context measurements never store text or mutate user content', async t => {
  const { hub, inputs } = await hubFixture(t, { contextProviders: [() => 'FIXTURE_PRIVATE_CONTEXT'] })
  const content = [{ type: 'text', text: '不是A，是B。' }]
  await hub.pushToSession({ chatId: 'private:12345', kind: 'private', userId: '12345' }, content, '12345')
  assert.deepEqual(inputs[0].content, content)
  assert.ok(hub.quality().contexts[0].contextChars > 0)
  assert.doesNotMatch(JSON.stringify(hub.quality()), /FIXTURE_PRIVATE_CONTEXT|不是A/)
  hub.onSessionEvent({ id: 'fixture-session' }, { type: 'turn/end', data: { reason: { kind: 'cancelled' } } })
})
