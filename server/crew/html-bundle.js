// 预览用的自包含 HTML：把工作区里的 CSS、图片、字体和普通脚本内联成 data:，
// 再交给基座截图。页面仍然从 data: 打开，读不到工作区外的文件，也不出网；
// 只认工作区内的本地资源，外链、缺失文件和超大资源保持原样（会渲染成缺资源）。
import { readFileSync, statSync } from 'node:fs'
import { dirname, extname, isAbsolute, join } from 'node:path'
import { isWithin } from './workspace/paths.js'

const MIME = {
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
}
const REMOTE = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i

const dataUri = (mime, bytes) => `data:${mime};base64,${bytes.toString('base64')}`

const resolveAsset = (value, base, root) => {
  const raw = String(value ?? '').trim()
  if (raw === '' || REMOTE.test(raw)) return null
  const path = isAbsolute(raw) ? join(root, raw.replace(/^[/\\]+/, '')) : join(base, raw)
  return isWithin(root, path) ? path : null
}

const readAsset = (value, base, root, budget) => {
  const path = resolveAsset(value, base, root)
  if (path === null) return null
  try {
    const size = statSync(path).size
    if (!statSync(path).isFile() || size > budget.perAsset || budget.used + size > budget.total) return null
    const bytes = readFileSync(path)
    budget.used += bytes.length
    const mime = MIME[extname(path).toLowerCase()] ?? 'application/octet-stream'
    budget.assets += 1
    return { path, mime, bytes }
  } catch {
    return null
  }
}

const inlineCssUrls = (css, cssPath, root, budget) => css.replace(
  /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi,
  (whole, _quote, value) => {
    if (REMOTE.test(String(value).trim())) return whole
    const asset = readAsset(value, dirname(cssPath), root, budget)
    return asset === null ? whole : `url("${dataUri(asset.mime, asset.bytes)}")`
  },
)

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

// 交付的 HTML 里还引用了哪些外部资源（CDN 样式/字体/图片/脚本）。
// 和预览的内联规则共用同一份标签/属性清单；返回去重后的地址。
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

export const bundleHtml = ({ file, root, maxTotalBytes = 5_000_000, maxAssetBytes = 4_000_000 } = {}) => {
  if (typeof file !== 'string' || typeof root !== 'string' || !isWithin(root, file)) {
    return { html: '', assets: 0, missing: [], truncated: false }
  }
  let html = readFileSync(file, 'utf8')
  const budget = { used: 0, total: maxTotalBytes, perAsset: maxAssetBytes, assets: 0 }
  const missing = []
  const base = dirname(file)
  const cssOf = href => {
    const asset = readAsset(href, base, root, budget)
    if (asset === null) {
      missing.push(String(href))
      return null
    }
    return inlineCssUrls(asset.bytes.toString('utf8'), asset.path, root, budget)
  }
  // stylesheet → style
  html = html.replace(/<link\b[^>]*>/gi, tag => {
    const href = attributeOf(tag, 'href')
    const rel = String(attributeOf(tag, 'rel') ?? '')
    if (href === null || !/\bstylesheet\b/i.test(rel)) return tag
    const css = cssOf(href)
    return css === null ? tag : `<style>${css}</style>`
  })
  // 普通脚本内联；module 脚本有相对 import，内联会断，保持原样交给浏览器（会失败）。
  html = html.replace(/<script\b([^>]*)\bsrc\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)([^>]*)>\s*<\/script>/gi, (whole, before, quoted, after) => {
    const type = String(attributeOf(whole, 'type') ?? '')
    if (/\bmodule\b/i.test(type)) {
      // 相对 import 的 module 脚本内联会断，保持原样；预览缺这一段，记下来。
      missing.push(quoted.replace(/^["']|["']$/g, ''))
      return whole
    }
    const src = quoted.replace(/^["']|["']$/g, '')
    const asset = readAsset(src, base, root, budget)
    if (asset === null) {
      missing.push(src)
      return whole
    }
    return `<script${before}${after}>${asset.bytes.toString('utf8')}</script>`
  })
  // src / poster 这类单地址属性
  html = html.replace(/<(img|source|video|audio|input|object)\b[^>]*>/gi, tag => tag.replace(
    /\b(src|poster|data)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi,
    (whole, name, quoted) => {
      const value = quoted.replace(/^["']|["']$/g, '')
      const asset = readAsset(value, base, root, budget)
      return asset === null ? whole : `${name}="${dataUri(asset.mime, asset.bytes)}"`
    },
  ))
  // style 块和 style 属性里的背景图/字体也要内联
  html = html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_whole, open, css, close) => `${open}${inlineCssUrls(css, file, root, budget)}${close}`)
  html = html.replace(/\bstyle\s*=\s*("([^"]*)"|'([^']*)')/gi, (whole, _quoted, double, single) => {
    const css = double ?? single ?? ''
    const inlined = inlineCssUrls(css, file, root, budget)
    return inlined === css ? whole : `style="${inlined.replaceAll('"', '&quot;')}"`
  })
  return {
    html,
    assets: budget.assets,
    missing,
    truncated: budget.used >= maxTotalBytes,
  }
}
