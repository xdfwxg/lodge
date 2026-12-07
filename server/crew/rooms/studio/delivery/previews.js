import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { auditPng } from '../../../visual-audit.js'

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
  const targets = visualFilesOf(files).slice(0, 2)
  if (
    targets.length === 0 ||
    typeof attachments?.uploadImage !== 'function' ||
    typeof room.repoPath !== 'string' ||
    room.repoPath === ''
  ) return []

  const dir = join(room.repoPath, '.lodge', 'previews')
  const previews = []
  for (const relative of targets) {
    const kind = kindOf(relative)
    const source = join(room.repoPath, relative)
    if (kind === null || !existsSync(source)) continue
    const label = basename(relative).replace(/[^\w.-]+/g, '-')
    try {
      mkdirSync(dir, { recursive: true })
    } catch {
      return []
    }
    let local = source
    let mime = MIME[extname(relative).toLowerCase()] ?? 'image/png'
    try {
      if (kind === 'html') {
        if (typeof capture !== 'function') continue
        local = join(dir, `stage-${stage + 1}-${label}.png`)
        const shot = await capture({ file: source, out: local, roots: [room.repoPath] })
        if (shot === null || !existsSync(shot)) continue
        mime = 'image/png'
      } else if (kind === 'svg') {
        if (typeof render !== 'function') continue
        local = join(dir, `stage-${stage + 1}-${label}.png`)
        const facts = await render({ file: source, out: local, width: 1200 })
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
      })
    } catch {
      // 预览是可选的；一种格式失败不影响其它交付物，也不影响验收本身。
    }
  }
  if (previews.length === 0) return []
  const saved = updateRound(room.id, current => {
    current.previews = [...(current.previews ?? []).filter(item => item.stage !== stage), ...previews]
    return { events: [] }
  })
  return (saved?.previews ?? previews).filter(item => item.stage === stage)
}
