import test from 'node:test'
import assert from 'node:assert/strict'
import { scenarios, prepareScenario, evaluateRun } from './evaluate.mjs'

test('32 synthetic multi-turn cases preserve actual world context and every input', () => {
  assert.equal(scenarios.length, 32); assert.equal(new Set(scenarios.map(s => s.id)).size, 32)
  for (const s of scenarios) {
    const p = prepareScenario(s)
    assert.deepEqual(p.messages.slice(1), s.messages)
    assert.match(p.messages[0].content, /不捏造共同回忆/)
    assert.ok(s.rubric)
  }
})
test('missing responses are not passes; lexical gates never claim human quality acceptance', () => {
  const empty = evaluateRun({ run: { model: 'fixture', configRevision: 'fixture' }, responses: [] })
  assert.equal(empty.totals.missing, 32)
  const result = evaluateRun({ run: { model: 'fixture', configRevision: 'fixture' }, responses: [{ id: 'correction-01', reply: '周五' }] })
  assert.equal(result.results[0].status, 'needs_review')
  const bad = evaluateRun({ run: { model: 'fixture', configRevision: 'fixture' }, responses: [{ id: 'correction-01', reply: '周四' }] })
  assert.equal(bad.results[0].status, 'failed')
})
test('evaluation refuses mismatched, duplicate, malformed and unlabelled runs', () => {
  for (const responses of [[{ id: 'unknown', reply: 'x' }], [{ id: 'correction-01', reply: null }], [{ id: 'correction-01', reply: 'x' }, { id: 'correction-01', reply: 'x' }]]) {
    assert.throws(() => evaluateRun({ run: { model: 'fixture', configRevision: 'v1' }, responses }))
  }
  assert.throws(() => evaluateRun({ responses: [] }))
})
