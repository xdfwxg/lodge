import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { auditPng } from '../../../visual-audit.js'
import { bundleHtml } from '../../../html-bundle.js'

const VISUAL = /\.(html?|svg|png|jpe?g|webp)$/i
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }

export const visualFilesOf = files => (Array.isArray(files) ? files : [])
  .filter(file => typeof file === 'string' && VISUAL.test(file))

const kindOf = file => {
  const ext = extname(file).toLowerCase()
  if (ext === '.html' || ext === '.htm') return 'html'
  if (ext === '.svg') return 'svg'
  return MIME[ext] === undefined ? null : 'image'
}

// 视觉类交付在复核前由平台自己变成一张图：HTML 走浏览器截图，SVG 走基座渲染器，
// 位图交付直接用原图。验收员和人先看图；执行官想迭代时仍可自己调用渲染工具。
// 同一个证据只做一次；没有渲染器或上传失败就安静跳过，不能让复核因此开不了场。
export const ensurePreviews = async ({ room, stageIndex, evidence, capture, render, attachments, updateRound }) => {
  const stage = Number(stageIndex)
  const existing = (room.previews ?? []).filter(item => item.stage === stage && item.evidenceId === evidence.id)
  if (existing.length > 0) return existing
  const files = Array.isArray(evidence.meta?.changedFiles)
    ? evidence.meta.changedFiles
    : Array.isArray(evidence.meta?.files) ? evidence.meta.files : []
  const targets = visualFilesOf(files).slice(0, 4)
  // 并行工作时证据来自各自的副本：文件在 evidence 自己的根里，不在房间主副本里。
  const root = typeof evidence.meta?.repoPath === 'string' && evidence.meta.repoPath !== ''
    ? evidence.meta.repoPath
    : room.repoPath
  if (
    targets.length === 0 ||
    typeof attachments?.uploadImage !== 'function' ||
    typeof root !== 'string' ||
    root === ''
  ) return []

  const dir = join(root, '.lodge', 'previews')
  const previews = []
  for (const relative of targets) {
    const kind = kindOf(relative)
    const source = join(root, relative)
    if (kind === null || !existsSync(source)) continue
    const label = basename(relative).replace(/[^\w.-]+/g, '-')
    try {
      mkdirSync(dir, { recursive: true })
    } catch {
      return []
    }
    let local = source
    let mime = MIME[extname(relative).toLowerCase()] ?? 'image/png'
    let missing = []
    try {
      if (kind === 'html') {
        if (typeof capture !== 'function') continue
        local = join(dir, `stage-${stage + 1}-${label}.png`)
        // 多文件设计稿先内联本地 CSS/图片/字体再截：页面仍是 data: 打开，不出网、不读工作区外。
        const bundled = bundleHtml({ file: source, root })
        missing = bundled.missing.slice(0, 6)
        const captureFile = bundled.html === ''
          ? source
          : join(dir, `stage-${stage + 1}-${label}.bundled.html`)
        if (captureFile !== source) writeFileSync(captureFile, bundled.html)
        const shot = await capture({ file: captureFile, out: local, roots: [root], timeoutMs: 30_000 })
        if (shot === null || !existsSync(shot)) continue
        mime = 'image/png'
      } else if (kind === 'svg') {
        if (typeof render !== 'function') continue
        local = join(dir, `stage-${stage + 1}-${label}.png`)
        // 透明设计稿用棋盘格做底：人看得清，空白检测也不会把透明误判成没渲染。
        const facts = await render({ root, file: source, out: local, width: 1200, background: 'checker', timeoutMs: 30_000 })
        if (facts?.out === undefined || !existsSync(facts.out)) continue
        local = facts.out
        mime = 'image/png'
      }
      const bytes = readFileSync(local)
      const audit = mime === 'image/png' ? await auditPng({ file: local }) : null
      const saved = await attachments.uploadImage(bytes, mime)
      const name = basename(saved?.path ?? '')
      if (name === '') continue
      previews.push({
        stage,
        evidenceId: evidence.id,
        label: relative,
        local,
        path: saved.path,
        name,
        mime,
        bytes: bytes.length,
        ...(audit === null ? {} : { audit }),
        // 外链、module 脚本和超大资源没有内联：预览会缺这一块，复核时要说清楚。
        ...(missing.length === 0 ? {} : { missing }),
      })
    } catch {
      // 预览是可选的；一种格式失败不影响其它交付物，也不影响验收本身。
    }
  }
  if (previews.length === 0) return []
  const saved = updateRound(room.id, current => {
    // 同一阶段可能有多份证据（并行）：只替换这份证据自己的预览，别把别人的删掉。
    current.previews = [
      ...(current.previews ?? []).filter(item => !(item.stage === stage && item.evidenceId === evidence.id)),
      ...previews,
    ]
    return { events: [] }
  })
  return (saved?.previews ?? previews).filter(item => item.stage === stage)
}
