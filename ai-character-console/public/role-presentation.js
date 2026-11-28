const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
export const themes = ['mist', 'forest', 'dusk']
const themeNames = { mist: '雾蓝', forest: '林绿', dusk: '暮紫' }

export function presentationModel(bundle, state = {}, now = Date.now()) {
  const fields = ['scene', 'activity', 'mood'].flatMap(key => {
    if (!state[key]) return []
    const time = Date.parse(state.fieldSources?.[key]?.at || state.updatedAt)
    return [{ key, label: { scene: '场景', activity: '活动', mood: '心情' }[key], value: String(state[key]),
      stale: !Number.isFinite(time) || now - time > 86400000 }]
  })
  const name = String(bundle.persona?.name || '角色')
  return { name, initial: Array.from(name)[0], fields,
    ongoing: (state.threads || []).filter(t => t.status === 'ongoing').slice(0, 3).map(t => String(t.title)),
    speech: ['这是角色的虚构近况。', ...fields.map(f => `${f.stale ? '上次记录的' : '已记录的'}${f.label}：${f.value}。`)].join('') }
}

export function presentationCard(bundle, state, theme = 'mist') {
  const model = presentationModel(bundle, state)
  return `<section class="role-presentation" data-theme="${themes.includes(theme) ? theme : 'mist'}" aria-label="角色展示">
    <div class="role-portrait" aria-hidden="true">${escape(model.initial)}</div>
    <div class="role-presentation-main"><span class="role-eyebrow">角色世界 · 虚构近况</span><h3>${escape(model.name)}</h3>
    <div class="role-state-chips">${model.fields.map(f => `<div><span>${escape(f.label)}${f.stale ? ' · 上次记录' : ''}</span><strong>${escape(f.value)}</strong></div>`).join('') || '<p>还没有记录近况，沿用原有人格。</p>'}</div>
    ${model.ongoing.length ? `<p class="role-ongoing">还在继续：${model.ongoing.map(escape).join(' · ')}</p>` : ''}
    <div class="role-presentation-controls"><label>展示配色 <select data-role-theme>${themes.map(t => `<option value="${t}" ${t === theme ? 'selected' : ''}>${themeNames[t]}</option>`).join('')}</select></label>
    <button type="button" class="btn" data-role-speak>朗读近况</button><button type="button" class="btn" data-role-stop disabled>停止</button></div>
    <p class="role-voice-status" role="status">仅手动使用浏览器本地中文语音，展示配色不改变人格。</p></div></section>`
}

export function bindPresentation(node, model, roleId, { speech = globalThis.speechSynthesis, Utterance = globalThis.SpeechSynthesisUtterance,
  storage, observe = callback => new MutationObserver(callback) } = {}) {
  const select = node.querySelector('[data-role-theme]'), play = node.querySelector('[data-role-speak]'), stop = node.querySelector('[data-role-stop]'), status = node.querySelector('[role=status]')
  const key = 'dsh-role-theme:' + roleId
  let active = null, disposed = false
  try { if (storage === undefined) storage = globalThis.localStorage; const saved = storage?.getItem(key); if (themes.includes(saved)) node.dataset.theme = select.value = saved } catch { storage = null }
  select.onchange = () => { if (!themes.includes(select.value)) return; node.dataset.theme = select.value; try { storage?.setItem(key, select.value) } catch {} }
  const voice = () => { try { return speech?.getVoices?.().find(v => v.localService === true && /^zh(?:-|_|$)/i.test(v.lang)) } catch { return undefined } }
  const ready = () => { play.disabled = !Utterance || !voice() || !model.fields.length; if (play.disabled) status.textContent = model.fields.length ? '当前浏览器没有可用的本地中文语音。' : '记录近况后可以朗读。' }
  function cancel() { if (active) { active.onend = active.onerror = null; active = null; try { speech.cancel() } catch {} } stop.disabled = true }
  play.onclick = () => {
    if (disposed || !node.isConnected) return
    const selected = voice(); if (!selected || !Utterance) { ready(); return }
    cancel(); const utterance = new Utterance(model.speech); active = utterance; utterance.voice = selected; utterance.lang = selected.lang
    utterance.onend = () => { if (active === utterance) { active = null; stop.disabled = true; status.textContent = '朗读结束。' } }
    utterance.onerror = () => { if (active === utterance) { active = null; stop.disabled = true; status.textContent = '本地朗读未完成，可重试。' } }
    stop.disabled = false; status.textContent = '正在朗读当前选择的虚构近况。'
    try { speech.speak(utterance) } catch { cancel(); status.textContent = '本地朗读暂不可用。' }
  }
  stop.onclick = () => { cancel(); status.textContent = '已停止朗读。' }
  speech?.addEventListener?.('voiceschanged', ready); ready()
  const watcher = observe(() => { if (!node.isConnected) dispose() })
  watcher.observe(node.ownerDocument, { childList: true, subtree: true })
  function dispose() { if (disposed) return; disposed = true; cancel(); watcher.disconnect(); speech?.removeEventListener?.('voiceschanged', ready); select.onchange = play.onclick = stop.onclick = null }
  return dispose
}
