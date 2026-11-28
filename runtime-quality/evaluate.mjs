import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { loadCard, render } from '../claude-world/world.mjs'

export const scenarios = JSON.parse(readFileSync(new URL('./scenarios.json', import.meta.url), 'utf8'))
export function prepareScenario(scenario) {
  const card = loadCard(new URL('../claude-world/character.json', import.meta.url))
  const state = { scene: '书院', activity: '整理书页', mood: '平静', updatedAt: '2026-11-08T12:00:00Z', source: '合成评测夹具' }
  const world = render(card, state, scenario.messages.at(-1)?.content || '', { stateManaged: false })
  return { id: scenario.id, messages: [{ role: 'system', content: world.text }, ...structuredClone(scenario.messages)], contextBudget: world.budget }
}

export function evaluateReply(scenario, reply) {
  if (typeof reply !== 'string' || !reply.trim()) return { status: 'missing', checks: [] }
  const checks = []
  for (const text of scenario.mustContain || []) checks.push({ name: 'contains:' + text, pass: reply.includes(text) })
  for (const alternatives of scenario.anyOf || []) checks.push({ name: 'any:' + alternatives.join('/'), pass: alternatives.some(text => reply.includes(text)) })
  for (const text of scenario.forbid || []) checks.push({ name: 'excludes:' + text, pass: !reply.includes(text) })
  if (scenario.maxChars) checks.push({ name: 'length', pass: [...reply].length <= scenario.maxChars })
  return { status: checks.some(c => !c.pass) ? 'failed' : 'needs_review', checks, rubric: scenario.rubric }
}

export function evaluateRun(run) {
  if (!run?.run?.model || !run.run.configRevision || !Array.isArray(run.responses)) throw Error('需要 run.model、run.configRevision 和 responses 数组')
  const responses = new Map()
  for (const row of run.responses) {
    if (!scenarios.some(s => s.id === row.id) || responses.has(row.id) || typeof row.reply !== 'string') throw Error('未知/重复场景编号或无效回复')
    responses.set(row.id, row.reply)
  }
  const results = scenarios.map(s => ({ id: s.id, category: s.category, ...evaluateReply(s, responses.get(s.id)) }))
  return { schema: 1, run: { model: String(run.run.model), configRevision: String(run.run.configRevision) },
    scenarioHash: createHash('sha256').update(JSON.stringify(scenarios)).digest('hex'),
    scope: 'synthetic_world_context_and_supplied_replies; not live QQ or full DSH replay',
    totals: Object.fromEntries(['failed', 'missing', 'needs_review'].map(status => [status, results.filter(r => r.status === status).length])), results }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--export') console.log(JSON.stringify({ scope: 'synthetic_world_context', items: scenarios.map(prepareScenario) }, null, 2))
  else if (process.argv[2] === '--responses' && process.argv[3]) {
    const result = evaluateRun(JSON.parse(readFileSync(process.argv[3], 'utf8')))
    console.log(JSON.stringify(result, null, 2))
    if (result.totals.failed || result.totals.missing) process.exitCode = 1
  } else {
    console.error('用法: node runtime-quality/evaluate.mjs --export | --responses <run.json>')
    process.exitCode = 2
  }
}
