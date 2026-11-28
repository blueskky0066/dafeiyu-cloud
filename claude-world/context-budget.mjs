// Whole-block budgeting: required facts/rules are never cut mid-sentence.
// A required overflow is reported, not silently removed. Units are UTF-16 chars,
// deliberately not advertised as model tokens.
export function assembleContext(blocks, { maxChars = 14000, enabled = true } = {}) {
  const budget = Number.isFinite(maxChars) && maxChars >= 0 ? Math.floor(maxChars) : 14000
  const rows = blocks.map((b, index) => ({ ...b, index, text: String(b.text ?? '') })).filter(b => b.text)
  const kept = new Set(rows.filter(b => b.required !== false).map(b => b.index))
  const size = () => rows.filter(b => kept.has(b.index)).reduce((n, b, i) => n + b.text.length + (i ? 2 : 0), 0)
  let used = size()
  for (const b of rows.filter(b => b.required === false).sort((a, b) => (b.priority || 0) - (a.priority || 0) || a.index - b.index)) {
    const cost = b.text.length + (kept.size ? 2 : 0)
    if (!enabled || used + cost <= budget) { kept.add(b.index); used += cost }
  }
  const selected = rows.filter(b => kept.has(b.index))
  return {
    text: selected.map(b => b.text).join('\n\n'),
    selected: selected.map(b => b.id ?? b.index),
    omitted: rows.filter(b => !kept.has(b.index)).map(b => b.id ?? b.index),
    metrics: { unit: 'utf16_chars', budget, before: rows.map(b => b.text).join('\n\n').length, after: used, requiredOverflow: used > budget },
  }
}

export function measureContext({ text = '', tools = [], input = [] } = {}) {
  let toolDefinitionChars = null
  try { toolDefinitionChars = JSON.stringify(tools.map(({ execute, ...definition }) => definition)).length } catch {}
  return { unit: 'utf16_chars', contextChars: String(text).length, toolCount: tools.length,
    toolDefinitionChars,
    inputTextChars: input.filter(b => b?.type === 'text').reduce((n, b) => n + String(b.text || '').length, 0),
    imageCount: input.filter(b => b?.type === 'image').length }
}
