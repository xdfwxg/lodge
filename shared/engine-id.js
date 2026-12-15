// 引擎名归一：id、画像别名、显示名都对得上；产品不再维护第二张别名表。
// 一台引擎的事实只有一份：基座画像。这里只做匹配和没人给名字时的可读兜底。

const textOf = value => (typeof value === 'string' ? value.trim() : '')
const tokenOf = value => textOf(value).toLowerCase().replace(/[\s._-]+/g, '')

const namesOf = engine => [
  engine?.id,
  engine?.engine,
  engine?.name,
  ...(Array.isArray(engine?.aliases) ? engine.aliases : []),
].map(textOf).filter(value => value !== '')

export const engineMatches = (engine, requested) => {
  const raw = textOf(requested)
  if (raw === '' || engine === null || typeof engine !== 'object') return false
  const wanted = tokenOf(raw)
  if (wanted === '') return false
  if (namesOf(engine).some(name => tokenOf(name) === wanted)) return true
  // 兼容 `<id>-<后缀>` 的常见写法（claude-cli / cursor-agent）；只认带分隔符的整段前缀。
  const lower = raw.toLowerCase()
  return [engine?.id, engine?.engine].map(textOf).filter(Boolean).some(id => {
    const key = id.toLowerCase()
    return lower.startsWith(`${key}-`) || lower.startsWith(`${key}_`) || lower.startsWith(`${key} `)
  })
}

export const findEngine = (engines, requested) => {
  const list = Array.isArray(engines) ? engines : []
  const raw = textOf(requested)
  if (raw === '') return undefined
  return list.find(engine => engine?.id === raw) ?? list.find(engine => engineMatches(engine, raw))
}

export const engineIdOf = (engines, requested) => findEngine(engines, requested)?.id ?? textOf(requested)

// 没有实例显示名时的兜底：`claude` → `Claude`，`deepseek-harness` → `DeepSeek Harness`。
export const engineLabelOf = id => textOf(id)
  .split(/[\s_-]+/)
  .filter(Boolean)
  .map(word => word[0].toUpperCase() + word.slice(1))
  .join(' ')
