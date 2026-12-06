// 行内代码里只有“像一个能打开的文件”才做成链接；命令、URL、通配符和普通标识符保持文字。
const EXTENSION = /\.(?:md|markdown|mdx|json|jsonc|json5|js|mjs|cjs|ts|mts|cts|tsx|jsx|css|scss|sass|less|html|htm|txt|yml|yaml|toml|sh|bash|zsh|fish|py|go|rs|java|kt|rb|php|sql|svg|png|jpe?g|gif|webp|avif|pdf|lock|env|ini|cfg|conf|xml|csv|log|diff|patch|graphql|gql|vue|svelte|astro|gitignore|dockerignore|npmrc)$/i
const IS_ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/])/
const DOT_RELATIVE = /^\.\.?\//
const LEAD_PUNCT = /^[（(【「『“"'`]+/
const TRAIL_PUNCT = /[）)】」』”"'`，。；：、！？,.;:!?]+$/
const SEPARATOR = /^[\s，。；：、！？,;]$/

export const isAbsoluteFilePath = value => IS_ABSOLUTE.test(String(value ?? ''))

export const resolveFilePath = (root, value) => {
  const path = String(value ?? '').trim()
  if (path === '') return ''
  if (isAbsoluteFilePath(path) || path.startsWith('~/')) return path
  const base = String(root ?? '').replace(/[\\/]+$/, '')
  if (base === '') return path
  return `${base}/${path.replace(/^\.\//, '')}`
}

// 返回 { path, line, column }；不是文件引用就返回 null。
export const filePathOf = value => {
  const text = String(value ?? '').trim()
  if (text === '' || /\s/.test(text)) return null
  if (/^(?:https?|mailto|file):/i.test(text)) return null
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return null
  if (/[*?]/.test(text)) return null
  if (/^--?/.test(text)) return null
  const match = text.match(/^(.+?)(?::(\d+))?(?::(\d+))?$/)
  if (match === null) return null
  const path = match[1]
  if (path === '' || path === '.' || path === '..') return null
  const bare = path.replace(/[\\/]+$/, '')
  if (bare === '' || bare === '~' || bare === '.' || bare === '..' || /^[A-Za-z]:$/.test(bare)) return null
  // 中文标点、引号和多余的冒号不是路径的一部分；Windows 盘符的冒号例外。
  if (/[，。；：、！？“”‘’「」『』（）()【】《》"'<>|]/.test(path)) return null
  if (path.includes(':') && !/^[A-Za-z]:[\\/]/.test(path)) return null
  // owner/repo 这类“带斜杠但不是文件”的标识符不点；相对目录写成 ./src/ 才认。
  const explicit = IS_ABSOLUTE.test(path) || path.startsWith('~/') || DOT_RELATIVE.test(path) || path.endsWith('/')
  if (!explicit && !EXTENSION.test(path)) return null
  return {
    path,
    line: match[2] === undefined ? null : Number(match[2]),
    column: match[3] === undefined ? null : Number(match[3]),
  }
}

// 把一段纯文本切成“空白/标点”和候选词；候选词再交给 filePathOf，UI 和动作面板共用一份切法。
export const pathTokensOf = value => {
  const tokens = []
  for (const part of String(value ?? '').split(/(\s+|[，。；：、！？,;])/)) {
    if (part === '') continue
    if (SEPARATOR.test(part)) {
      tokens.push({ lead: '', text: part, trail: '', file: null })
      continue
    }
    const lead = part.match(LEAD_PUNCT)?.[0] ?? ''
    const body = part.slice(lead.length)
    const trail = body.match(TRAIL_PUNCT)?.[0] ?? ''
    const core = body.slice(0, body.length - trail.length)
    tokens.push({ lead, text: core, trail, file: filePathOf(core) })
  }
  return tokens
}

export const filePathsOf = value => {
  const seen = new Map()
  for (const token of pathTokensOf(value)) {
    if (token.file !== null && !seen.has(token.file.path)) seen.set(token.file.path, token.file)
  }
  return [...seen.values()]
}
