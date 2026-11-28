import '../scripts/test-network-guard.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { hubFixture } from './hub-fixture.mjs'
const { createOneBotClient } = await import(process.env.ONEBOT_SOURCE_FILE ? pathToFileURL(process.env.ONEBOT_SOURCE_FILE).href : '../dafeiyu-recovery/onebot-client.mjs')
const { createDeliveryStore } = await import(process.env.RECEIPT_SOURCE_FILE ? pathToFileURL(process.env.RECEIPT_SOURCE_FILE).href : './delivery-store.mjs')

for (const transport of ['http', 'ws']) for (const packet of [
  { status: 'async', retcode: 1 }, { retcode: 1 }, { status: 'ok', retcode: 100 },
  { status: 'failed', retcode: 0 }, { status: 'ok', retcode: '0' },
]) test(`${transport} ambiguous ${JSON.stringify(packet)} never triggers voice fallback`, async t => {
  let physicalCalls = 0
  class Socket {
    constructor() { this.readyState = 1; queueMicrotask(() => this.onopen?.()) }
    close() { this.readyState = 3 }
    send(raw) { physicalCalls++; const { echo } = JSON.parse(raw); queueMicrotask(() => this.onmessage({ data: JSON.stringify({ ...packet, echo }) })) }
  }
  const old = globalThis.WebSocket; globalThis.WebSocket = Socket; t.after(() => { globalThis.WebSocket = old })
  t.mock.method(globalThis, 'fetch', async () => { physicalCalls++; return { ok: true, json: async () => packet } })
  const client = createOneBotClient({ endpoint: () => ({ httpUrl: transport === 'http' ? 'http://127.0.0.1' : '', wsUrl: 'ws://127.0.0.1' }), onEvent() {}, log: { info() {}, warn() {} } })
  client.start(); t.after(() => client.stop())
  const fx = await hubFixture(t, { config: { voice: { enabled: true } }, call: (...args) => client.call(...args),
    tts: { speak: async () => ({ file: join(fx.dir, 'voice.wav'), engine: 'fixture' }) } })
  fs.writeFileSync(join(fx.dir, 'voice.wav'), 'synthetic')
  await fx.hub.sendVoice('private:12345', 'synthetic voice')
  assert.equal(physicalCalls, 1, 'ambiguous acceptance must not cause another physical send')
  assert.equal(fx.hub.quality().receipts[0].state, 'unknown')
})

test('explicit rejection retains safe text fallback and ordinary success stays accepted', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ++calls === 1 ? { status: 'failed', retcode: 100 } : { status: 'ok', retcode: 0, data: { message_id: 3 } } }))
  const client = createOneBotClient({ endpoint: () => ({ httpUrl: 'http://127.0.0.1' }), onEvent() {}, log: {} })
  const fx = await hubFixture(t, { config: { voice: { enabled: true } }, call: (...args) => client.call(...args),
    tts: { speak: async () => ({ file: join(fx.dir, 'voice.wav'), engine: 'fixture' }) } })
  fs.writeFileSync(join(fx.dir, 'voice.wav'), 'synthetic')
  await fx.hub.sendVoice('private:12345', 'synthetic voice')
  assert.equal(calls, 2)
  assert.deepEqual(fx.hub.quality().receipts.map(r => r.state).sort(), ['accepted', 'rejected'])
})

test('retention removes finished unknown intents but preserves actual in-flight request', t => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'quality-retention-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let fail = false, now = 100
  t.mock.method(Date, 'now', () => now++)
  const store = createDeliveryStore({ directory: () => dir, io: { ...fs, renameSync(...args) { if (fail) throw Error('disk'); fs.renameSync(...args) } } })
  const args = { chatId: 'private:12345', roundId: 'fixture', sequence: 1, action: 'send_private_msg', kinds: [] }
  const active = store.begin(args), ended = store.begin(args)
  fail = true; assert.throws(() => store.finish(ended, { state: 'accepted' })); fail = false
  for (let i = 0; i < 500; i++) {
    const id = randomUUID()
    fs.writeFileSync(join(dir, id + '.json'), JSON.stringify({ schema: 1, id, state: 'accepted', startedAt: 1000 + i }))
  }
  const latest = store.begin(args); store.finish(latest, { state: 'accepted' })
  assert.equal(fs.existsSync(join(dir, ended.row.id + '.json')), false, 'completed I/O failure is not forever in-flight')
  assert.equal(fs.existsSync(join(dir, active.row.id + '.json')), true)
})
