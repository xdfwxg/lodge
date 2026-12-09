import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, readFileSync, rmSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { ensureDirInside, isWithin } from '../../../workspace/paths.js'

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

const digestOf = bytes => createHash('sha256').update(bytes).digest('hex')

// 任务里作为输入交给成员的图片也是事实：和交付渲染并排交给验收员和人，
// 不要求模型自己去找原图。最多两张，避免附件和 token 膨胀。
const INPUT_VISUAL = /\.(?:png|jpe?g|webp|svg)$/i
export const inputVisualsOf = inputs => (Array.isArray(inputs) ? inputs : [])
  .map(value => (typeof value === 'string' ? value.trim() : ''))
  .filter(value => value !== '' && INPUT_VISUAL.test(value))
  .slice(0, 2)

// 视觉类交付在复核前由平台自己变成一张图：HTML 走浏览器截图，SVG 走基座渲染器，
// 位图交付直接用原图。验收员核对客观内容，视觉效果由人看；执行官迭代时仍可自己调用渲染工具。
// 同一个证据只做一次；没有渲染器或上传失败就安静跳过，不能让复核因此开不了场。
// 预览生成在交付方的副本里、上传到基座附件目录；验收员的沙箱读不到这两处。
// 复核前把图复制进验收员自己的副本，prompt 指向这份可读的路径；插件/人看到的仍是上传那份。
export const verifierShotsOf = ({ shots, worktree, copy = copyFileSync } = {}) => {
  if (!Array.isArray(shots) || typeof worktree !== 'string' || worktree === '') return shots ?? []
  const dir = join(worktree, '.lodge', 'previews')
  return shots.map((shot, index) => {
    const source = typeof shot?.local === 'string' ? shot.local : ''
    if (source === '' || !existsSync(source)) return shot
    // 预览源是成员副本里的文件，可能被换成指到工作区外的软链：不跟着链接读。
    try {
      if (lstatSync(source).isSymbolicLink()) return shot
    } catch {
      return shot
    }
    const name = basename(shot?.name !== '' && typeof shot?.name === 'string' ? shot.name : source)
      .replace(/[^\w.-]+/g, '-') || `preview-${index + 1}`
    const target = join(dir, `${index + 1}-${name}`)
    try {
      // 真正要复制时才建目录：目录可能是成员换过的软链，先验真实路径。
      ensureDirInside(worktree, dir)
      // 目标可能本身就是软链：先移除链接，再复制独立文件。
      rmSync(target, { force: true })
      copy(source, target)
    } catch {
      return shot
    }
    return { ...shot, path: target }
  })
}

// 基座只给数字，产品给这句话。审计失败不影响预览：没有数字就按没有审计继续。
const auditFactsOf = async (audit, file, roots = []) => {
  if (typeof audit !== 'function') return null
  try {
    const facts = await audit({ file, roots })
    if (facts === null || facts === undefined) return null
    const width = Number(facts.width)
    const height = Number(facts.height)
    const colors = Number(facts.colors)
    const contrast = Number(facts.contrast)
    if (![width, height, colors, contrast].every(Number.isFinite)) return null
    const blank = facts.blank === true
    return {
      width,
      height,
      colors,
      contrast,
      blank,
      notes: [
        blank ? '画面接近纯色，像没渲染出来' : `画面有 ${colors} 种颜色、明暗对比 ${contrast}`,
        `尺寸 ${width}×${height}`,
      ],
    }
  } catch {
    return null
  }
}

export const ensurePreviews = async ({ room, stageIndex, evidence, capture, render, audit = null, attachments, updateRound, savePreviews = null, inputs = [] }) => {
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

  let dir = ''
  try {
    // 预览目录在成员工作区里，可能是换过的软链：先验真实路径再写。
    dir = ensureDirInside(root, join(root, '.lodge', 'previews'))
  } catch {
    return []
  }
  const previews = []
  // 首屏之外的页底只给第一个 HTML 交付物补一张，避免预览数量和耗时翻倍。
  let htmlBottomDone = false
  for (const relative of targets) {
    const kind = kindOf(relative)
    const source = join(root, relative)
    // 交付文件可能是指到工作区外的软链：不读、不渲染。
    if (kind === null || !existsSync(source) || !isWithin(root, source)) continue
    const label = basename(relative).replace(/[^\w.-]+/g, '-')
    let local = source
    let mime = MIME[extname(relative).toLowerCase()] ?? 'image/png'
    let missing = []
    try {
      if (kind === 'html') {
        if (typeof capture !== 'function') continue
        local = join(dir, `stage-${stage + 1}-${label}.png`)
        // 基座先内联本地 CSS/图片/字体再截：页面仍是 data: 打开，不出网、不读工作区外。
        // 这里只给页面和输出；读哪些资源、缺了什么都由基座回。
        rmSync(local, { force: true })
        const shot = await capture({ file: source, out: local, roots: [root], timeoutMs: 30_000, bundle: true })
        if (shot === null || typeof shot.out !== 'string' || !existsSync(shot.out)) continue
        local = shot.out
        missing = Array.isArray(shot.bundle?.missing) ? shot.bundle.missing.slice(0, 6) : []
        mime = 'image/png'
      } else if (kind === 'svg') {
        if (typeof render !== 'function') continue
        local = join(dir, `stage-${stage + 1}-${label}.png`)
        // 透明设计稿用棋盘格做底：人看得清，空白检测也不会把透明误判成没渲染。
        rmSync(local, { force: true })
        const facts = await render({ root, file: source, out: local, width: 1200, background: 'checker', timeoutMs: 30_000 })
        if (facts?.out === undefined || !existsSync(facts.out)) continue
        local = facts.out
        mime = 'image/png'
      }
      const bytes = readFileSync(local)
      const auditFacts = mime === 'image/png' ? await auditFactsOf(audit, local, [root]) : null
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
        ...(auditFacts === null ? {} : { audit: auditFacts }),
        // 外链、module 脚本和超大资源没有内联：预览会缺这一块，复核时要说清楚。
        ...(missing.length === 0 ? {} : { missing }),
      })
      // 1200×900 只是首屏；同一份布局把 body 上移到底，再截一张页底。
      // 不改窗口高度，vh 布局和真实页面一致；首屏与页底相同时不重复上传。
      if (kind === 'html' && !htmlBottomDone) {
        htmlBottomDone = true
        const bottomOut = join(dir, `stage-${stage + 1}-${label}.bottom.png`)
        rmSync(bottomOut, { force: true })
        const bottomShot = await capture({
          file: source,
          out: bottomOut,
          roots: [root],
          timeoutMs: 30_000,
          bundle: true,
          view: 'bottom',
        })
        if (bottomShot !== null && typeof bottomShot.out === 'string' && existsSync(bottomShot.out)) {
          const bottomBytes = readFileSync(bottomShot.out)
          if (digestOf(bottomBytes) !== digestOf(bytes)) {
            const bottomSaved = await attachments.uploadImage(bottomBytes, 'image/png')
            const bottomName = basename(bottomSaved?.path ?? '')
            if (bottomName !== '') {
              previews.push({
                stage,
                evidenceId: evidence.id,
                label: relative,
                view: 'bottom',
                local: bottomShot.out,
                path: bottomSaved.path,
                name: bottomName,
                mime: 'image/png',
                bytes: bottomBytes.length,
                ...(missing.length === 0 ? {} : { missing }),
              })
            }
          }
        }
      }
    } catch {
      // 预览是可选的；一种格式失败不影响其它交付物，也不影响验收本身。
    }
  }
  // 输入参考图只跟着这次交付一起挂：交付图都没出来的话，单独挂原图没有意义。
  const references = []
  if (previews.length > 0) {
    for (const relative of inputVisualsOf(inputs)) {
      const kind = kindOf(relative)
      const source = join(root, relative)
      if (kind === null || kind === 'html' || !existsSync(source) || !isWithin(root, source)) continue
      const label = `输入 · ${relative}`
      const fileLabel = basename(relative).replace(/[^\w.-]+/g, '-')
      try {
        let local = source
        let mime = MIME[extname(relative).toLowerCase()] ?? 'image/png'
        if (kind === 'svg') {
          if (typeof render !== 'function') continue
          local = join(dir, `stage-${stage + 1}-input-${fileLabel}.png`)
          rmSync(local, { force: true })
          const facts = await render({ root, file: source, out: local, width: 1200, background: 'checker', timeoutMs: 30_000 })
          if (facts?.out === undefined || !existsSync(facts.out)) continue
          local = facts.out
          mime = 'image/png'
        }
        const bytes = readFileSync(local)
        const saved = await attachments.uploadImage(bytes, mime)
        const name = basename(saved?.path ?? '')
        if (name === '') continue
        references.push({
          stage,
          evidenceId: evidence.id,
          label,
          reference: true,
          local,
          path: saved.path,
          name,
          mime,
          bytes: bytes.length,
        })
      } catch {
        // 输入图只是对照材料；一种格式失败不影响交付预览和验收。
      }
    }
  }
  if (previews.length === 0) return []
  // 同一阶段可能有多份证据（并行）：只替换这份证据自己的预览，别把别人的删掉。
  const nextPreviews = [
    ...(room.previews ?? []).filter(item => !(item.stage === stage && item.evidenceId === evidence.id)),
    ...references,
    ...previews,
  ]
  const saved = typeof savePreviews === 'function'
    ? await savePreviews(nextPreviews)
    : updateRound(room.id, current => {
      current.previews = nextPreviews
      return { events: [] }
    })
  return (saved?.previews ?? nextPreviews).filter(item => item.stage === stage)
}
