const extOf = path => {
  const clean = String(path ?? '').split(/[?#]/)[0].trim().toLowerCase()
  const name = clean.slice(Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\')) + 1)
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot + 1)
}

const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'ico'])
const MARKDOWN = new Set(['md', 'markdown', 'mdx'])
const TEXT = new Set([
  'txt', 'text', 'log', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'ini',
  'xml', 'html', 'htm', 'css', 'scss', 'less', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx',
  'vue', 'svelte', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cc', 'cpp',
  'hpp', 'cs', 'php', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'sql', 'diff', 'patch',
  'graphql', 'gql', 'env', 'conf', 'config',
])
const MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
}

export const artifactKindOf = path => {
  const ext = extOf(path)
  if (IMAGE.has(ext)) return 'image'
  if (MARKDOWN.has(ext)) return 'document'
  if (TEXT.has(ext)) return 'text'
  return 'file'
}

export const imageMimeOf = path => MIME[extOf(path)] ?? 'application/octet-stream'

// 一条路径是不是“要看的图”：图片格式，或平台会渲染成图的 HTML。
// 只认扩展名，不猜内容；这是机械事实，不是语义判断。
const VISUAL_PATH = /\.(?:html?|svg|png|jpe?g|gif|webp|avif|bmp|ico)(?![a-z0-9])/i

export const isVisualPath = path => (
  typeof path === 'string' && path.trim() !== '' &&
  (artifactKindOf(path) === 'image' || /\.html?$/i.test(path.trim()))
)

// 目标/交付物里常把路径写成一句话（“交付 assets/bird-fixed.svg：矢量重画”），
// 这时按整句话找扩展名；只用于触发能力检查，不据此判断任务性质。
export const mentionsVisualPath = value => typeof value === 'string' && VISUAL_PATH.test(value)
