import '../scripts/test-network-guard.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createShareHistory, chooseExperiences } from './selection.mjs'
import { createExperienceService } from './experience.mjs'
import module from './index.mjs'
import { hubFixture } from '../runtime-quality/hub-fixture.mjs'

const chatId = 'private:12345', now = 1900000000000
const video = { id: 'bili:one', source: 'bili', bvid: 'BV1234567890', title: '飞控无人机调试记录', status: 'completed',
  reportAvailable: true, visualTimelineComplete: true, url: 'https://www.bilibili.com/video/BV1234567890', sortAt: now }
const post = { id: 'heybox:1', source: 'heybox', title: '无人机新游戏', status: 'browsed', url: 'https://www.xiaoheihe.cn/app/bbs/link/1', sortAt: now - 1 }
function directory(t) { const dir = fs.mkdtempSync(join(tmpdir(), 'experience-sharing-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir }

test('suggestions require relevance and actual completion; duplicate video jobs count once', () => {
  const rows = [video, post, { ...video, id: 'bili:retry' }, { ...video, bvid: 'BV9999999999', status: 'running' },
    { ...post, id: 'heybox:stale', stale: true }, { ...post, id: 'heybox:unrelated', title: '美食' }]
  const result = chooseExperiences(rows, { chatId, query: '无人机' })
  assert.deepEqual(result.map(r => r.id), [video.id, post.id])
  assert.deepEqual(chooseExperiences(rows, { chatId, query: '没有相关话题' }), [])
  assert.throws(() => chooseExperiences(rows, { chatId, query: '' }))
  assert.throws(() => chooseExperiences(rows, { chatId, query: '无人机', limit: 6 }))
})

test('accepted and unknown URLs survive restart cooldown, with separate audiences and expiry', t => {
  const dir = directory(t), history = createShareHistory(dir, { now: () => now })
  history.record({ chatId, text: video.url, state: 'accepted' }, [video])
  history.record({ chatId, text: post.url, state: 'unknown' }, [post])
  const restored = createShareHistory(dir).read()
  assert.deepEqual(chooseExperiences([video, post], { chatId, query: '无人机', history: restored, now }), [])
  assert.equal(chooseExperiences([video, post], { chatId: 'group:12345', query: '无人机', history: restored, now }).length, 2)
  assert.equal(chooseExperiences([video, post], { chatId, query: '无人机', history: restored, now: now + 86400001 }).length, 2)
  const raw = fs.readFileSync(join(dir, 'shares.json'), 'utf8')
  assert.doesNotMatch(raw, /private:|无人机|bilibili|xiaoheihe|BV123/)
  assert.equal(fs.statSync(join(dir, 'shares.json')).mode & 0o777, 0o600)
})

test('failed, filtered, generated-only titles and lookalike URLs cannot become shares', t => {
  const history = createShareHistory(directory(t))
  for (const event of [
    { text: video.url, state: 'rejected' }, { text: video.url, state: 'not_sent' },
    { text: video.title, state: 'accepted' }, { text: video.url + 'evil', state: 'accepted' },
  ]) history.record({ ...event, chatId }, [video])
  assert.deepEqual(history.read(), [])
  history.record({ chatId, text: '(' + video.url + ')', state: 'accepted' }, [video])
  assert.equal(history.read().length, 1)
})

test('history I/O failure fails recommendation closed; corrupted history is not silently reset', t => {
  const dir = directory(t), history = createShareHistory(dir, { io: { ...fs, renameSync() { throw Error('disk failure') } } })
  assert.throws(() => history.record({ chatId, text: video.url, state: 'accepted' }, [video]))
  assert.throws(() => history.read(), /暂停推荐/)
  assert.equal(fs.readdirSync(dir).length, 0)
  fs.writeFileSync(join(dir, 'shares.json'), '{bad')
  assert.throws(() => createShareHistory(dir).read())
})

test('recommendation validates before I/O and does not return results after disposal', async t => {
  let release, calls = 0
  const gate = new Promise(r => { release = r })
  const service = createExperienceService({ shareHistory: createShareHistory(directory(t)), client: {
    catalog: async () => { calls++; await gate; return { records: [] } }, heybox: async () => { calls++; return { records: [] } },
  } })
  await assert.rejects(service.recommend({ chatId, query: '' })); assert.equal(calls, 0)
  const pending = service.recommend({ chatId, query: '无人机' })
  service.dispose(); release(); await assert.rejects(pending, /停止/); assert.equal(calls, 1)
})

test('actual hub receipt drives bound module cooldown; explicit history queries remain available', async t => {
  const fx = await hubFixture(t), factories = [], disposers = []
  t.mock.method(globalThis, 'fetch', async input => new Response(JSON.stringify(String(input).includes('/catalog')
    ? { ok: true, instanceId: '88888', records: [] }
    : { ok: true, records: [{ postId: '1', title: post.title, at: now }] })))
  module.setup({ config: () => fx.config, settings: () => module.defaults, dataDir: () => join(fx.dir, 'sharing'),
    core: { hub: fx.hub }, tool: f => factories.push(f), defineTool: x => x, context() {}, every() {}, route() {}, onDispose: f => disposers.push(f) })
  t.after(() => disposers.forEach(f => f()))
  const tool = factories[0]({ chat: { kind: 'private', userId: '12345' } })[0]
  let result = await tool.execute({ mode: 'recommend', query: '无人机' })
  assert.equal(result.records.length, 1)
  await fx.hub.capture(() => fx.hub.sendText(chatId, post.url))
  assert.equal((await tool.execute({ mode: 'recommend', query: '无人机' })).records.length, 1)
  await fx.hub.sendText(chatId, post.url)
  assert.equal((await tool.execute({ mode: 'recommend', query: '无人机' })).records.length, 0)
  assert.equal((await tool.execute({ query: '无人机' })).records.length, 1)
  fx.config.botQQ = '99999'; result = await tool.execute({ mode: 'recommend', query: '无人机' }); assert.equal(result.ok, false)
})
