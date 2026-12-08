// 交付的 HTML 还引用了哪些外部资源：这是提交门的产品规则，不是渲染能力。
// 渲染用的自包含内联在基座里；这里只负责回答“有没有外链”。
const attributeOf = (tag, name) => {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
  return match === null ? null : (match[2] ?? match[3] ?? match[4] ?? '')
}

const RESOURCE_TAGS = /<(?:link|script|img|source|video|audio|input|object)\b[^>]*>/gi
const CSS_URL = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi
const CSS_IMPORT = /@import\s+(?:url\(\s*)?(['"])([^'"]+)\1/gi

// 只认资源地址，不认普通链接：<a href> 是用户点开的外链，不算页面资源。
const remoteOf = value => {
  const raw = String(value ?? '').trim()
  if (raw === '' || /^data:/i.test(raw) || raw.startsWith('#')) return null
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(raw) ? raw : null
}

// 返回去重后的外部资源地址。
export const remoteResourceRefsOf = html => {
  const text = typeof html === 'string' ? html : ''
  const found = []
  const push = value => {
    const remote = remoteOf(value)
    if (remote !== null) found.push(remote)
  }
  for (const match of text.matchAll(RESOURCE_TAGS)) {
    for (const name of ['href', 'src', 'poster', 'data']) {
      const value = attributeOf(match[0], name)
      if (value !== null) push(value)
    }
    const srcset = attributeOf(match[0], 'srcset')
    if (srcset !== null) {
      for (const candidate of srcset.split(',')) {
        const url = candidate.trim().split(/\s+/)[0]
        if (url !== undefined) push(url)
      }
    }
  }
  for (const match of text.matchAll(CSS_URL)) push(match[2])
  for (const match of text.matchAll(CSS_IMPORT)) push(match[2])
  return [...new Set(found)]
}
