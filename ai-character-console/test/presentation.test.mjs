import test from 'node:test'
import assert from 'node:assert/strict'
import { presentationModel, presentationCard, bindPresentation } from '../public/role-presentation.js'

test('presentation distinguishes stale fictional fields, omits empty data and escapes untrusted strings', () => {
  const now = Date.now(), bundle = { persona: { name: '<img onerror=evil>' } }, state = { scene: '书房', mood: '<script>bad</script>', activity: '',
    updatedAt: new Date(now - 2 * 86400000).toISOString(), fieldSources: { mood: { at: new Date(now).toISOString() } }, threads: [{ title: '旧书', status: 'ongoing' }, { title: '完成', status: 'done' }] }
  const model = presentationModel(bundle, state, now), html = presentationCard(bundle, state)
  assert.equal(model.fields[0].stale, true); assert.equal(model.fields[1].stale, false)
  assert.match(model.speech, /虚构近况/); assert.match(model.speech, /上次记录的场景/)
  assert.doesNotMatch(html, /<script>|<img/); assert.match(html, /&lt;script&gt;/)
  assert.deepEqual(model.ongoing, ['旧书'])
  assert.equal(presentationModel({}, {}).fields.length, 0)
})

function fixture() {
  const controls = Object.fromEntries(['[data-role-theme]', '[data-role-speak]', '[data-role-stop]', '[role=status]'].map(k => [k, {}]))
  const node = { isConnected: true, dataset: {}, ownerDocument: {}, querySelector: k => controls[k] }
  const spoken = [], saved = new Map(); let cancel = 0, mutation, detached = false
  const voices = [{ lang: 'zh-CN', localService: false }, { lang: 'zh-CN', localService: true }]
  const speech = { getVoices: () => voices, speak: v => spoken.push(v), cancel: () => { cancel++ }, addEventListener() {}, removeEventListener() {} }
  const dispose = bindPresentation(node, { fields: [{}], speech: '这是角色的虚构近况。' }, 'role-a', {
    speech, Utterance: class { constructor(text) { this.text = text } },
    storage: { getItem: k => saved.get(k), setItem: (k, v) => saved.set(k, v) },
    observe: cb => { mutation = cb; return { observe() {}, disconnect() { detached = true } } },
  })
  return { controls, node, spoken, saved, voices, dispose, mutate: () => mutation(), canceled: () => cancel, detached: () => detached }
}

test('voice is manual and local only; changing role DOM stops playback and releases handlers', () => {
  const f = fixture(); assert.equal(f.spoken.length, 0)
  f.controls['[data-role-speak]'].onclick()
  assert.equal(f.spoken.length, 1); assert.equal(f.spoken[0].voice.localService, true)
  f.node.isConnected = false; f.mutate()
  assert.equal(f.canceled(), 1); assert.equal(f.detached(), true); assert.equal(f.controls['[data-role-speak]'].onclick, null)
  f.dispose(); assert.equal(f.canceled(), 1)
})

test('theme is scoped to a role and constrained; remote-only speech does not play', () => {
  const f = fixture(), select = f.controls['[data-role-theme]']
  select.value = 'forest'; select.onchange(); assert.equal(f.saved.get('dsh-role-theme:role-a'), 'forest')
  select.value = '<script>'; select.onchange(); assert.equal(f.node.dataset.theme, 'forest')
  f.voices.splice(1); f.controls['[data-role-speak]'].onclick(); assert.equal(f.spoken.length, 0)
  assert.equal(f.controls['[data-role-speak]'].disabled, true); f.dispose()
})
