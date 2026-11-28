import { readFile, mkdtemp, rm } from 'node:fs/promises'
import * as fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createDeliveryStore, trackedSend } from './delivery-store.mjs'
import { measureContext } from './context-budget.mjs'

export async function hubFixture(t, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'quality-hub-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = (await readFile(process.env.HUB_SOURCE_FILE || new URL('../plugins/aurabot-src/hub.js', import.meta.url), 'utf8')).replace(/^import .*\n/gm, '').replace(/^export /gm, '')
  let mapping = { chats: {} }
  const deps = { randomUUID, AsyncLocalStorage, createDeliveryStore, trackedSend, measureContext,
    ...Object.fromEntries(['appendFileSync', 'mkdirSync', 'readFileSync', 'existsSync', 'readdirSync', 'unlinkSync'].map(k => [k, fs[k]])),
    join, homedir: () => dir, dataDir: n => join(dir, n), readJson: () => mapping, writeJson: (_, value) => { mapping = value },
    parseMessageEvent: v => v, parseReply: overrides.parseReply || (text => ({ items: text.split('|').map(value => ({ kind: 'text', value })) })),
    bubbleDelay: () => 0, wantsVoice: () => false, decideGroupReply: () => ({ reply: true, mode: 'must' }),
    policyFor: () => ({}), topicRelevance: () => 0, checkAllowed: () => ({ allowed: true }), levelFor: () => 'chat',
    presetFor: () => 'chat', isOwner: () => false, fetchImage: async () => Buffer.from('fixture'), segmentBytes: () => {},
    toMono16k: () => {}, mimeOf: () => '', redact: x => x, defaultModel: () => null }
  const create = new Function(...Object.keys(deps), source + '\nreturn createHub;')(...Object.values(deps))
  const config = { enabled: true, dryRun: false, botQQ: '88888', ownerQQ: '12345', model: {},
    merge: { enabled: false }, group: { overrides: {} }, voice: { enabled: false }, stickers: { enabled: false }, ...overrides.config }
  const calls = [], activities = [], contexts = [], inputs = []
  const agent = { session: { id: 'fixture-session' }, ctx: { systemPrompt: { context: value => { contexts.push(value); return () => {} } } },
    followup: async message => { inputs.push(message); for (const c of contexts) c.text() } }
  const dsh = { agents: new Map(), workspaceRegistry: { list: () => [{ id: 'fixture', path: join(dir, 'Aurabot/qq-chats') }] },
    get: () => ({ create: async () => ({ sessionId: agent.session.id }), rename: async () => {}, resolveAgent: async () => ({ agent }) }) }
  const hub = create({ dsh, getConfig: () => config, log: { debug() {}, info() {}, warn() {}, error() {} },
    onebot: { call: async (...args) => { calls.push(args); return overrides.call ? overrides.call(...args) : { message_id: calls.length } } },
    stickers: {}, onActivity: value => activities.push(value), contextProviders: overrides.contextProviders,
    tts: overrides.tts, hooks: overrides.hooks })
  return { hub, dir, config, calls, activities, contexts, inputs, agent }
}
