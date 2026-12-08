import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { auditPng } from '../../../visual-audit.js'
import { bundleHtml } from '../../../html-bundle.js'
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

// 页底预览：同一份窗口高度，把 body 整体上移到页面底；固定定位的元素仍贴在视口上，
// 和真实滚动一致。只在预览副本里注入，交付文件不动。
const bottomVariantOf = html => {
  const script = '<script>addEventListener("load",function(){var h=document.documentElement.scrollHeight;var v=window.innerHeight;if(h>v+8){document.body.style.setProperty("margin-top","-"+(h-v)+"px","important")}})</script>'
  const at = html.toLowerCase().lastIndexOf('</body>')
  return at < 0 ? `${html}${script}` : `${html.slice(0, at)}${script}${html.slice(at)}`
}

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

export const ensurePreviews = async ({ room, stageIndex, evidence, capture, render, attachments, updateRound, inputs = [] }) => {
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
    let htmlSource = ''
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
        if (captureFile !== source) {
          // 目标可能是成员换过的软链：先移除链接本身，再写预览副本。
          rmSync(captureFile, { force: true })
          writeFileSync(captureFile, bundled.html)
        }
        htmlSource = bundled.html === '' ? readFileSync(source, 'utf8') : bundled.html
        rmSync(local, { force: true })
        const shot = await capture({ file: captureFile, out: local, roots: [root], timeoutMs: 30_000 })
        if (shot === null || !existsSync(shot)) continue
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
      // 1200×900 只是首屏；同一份布局把 body 上移到底，再截一张页底。
      // 不改窗口高度，vh 布局和真实页面一致；首屏与页底相同时不重复上传。
      if (kind === 'html' && !htmlBottomDone && htmlSource !== '') {
        htmlBottomDone = true
        const bottomFile = join(dir, `stage-${stage + 1}-${label}.bottom.html`)
        rmSync(bottomFile, { force: true })
        writeFileSync(bottomFile, bottomVariantOf(htmlSource))
        const bottomOut = join(dir, `stage-${stage + 1}-${label}.bottom.png`)
        rmSync(bottomOut, { force: true })
        const bottomShot = await capture({ file: bottomFile, out: bottomOut, roots: [root], timeoutMs: 30_000 })
        if (bottomShot !== null && existsSync(bottomShot)) {
          const bottomBytes = readFileSync(bottomShot)
          if (digestOf(bottomBytes) !== digestOf(bytes)) {
            const bottomSaved = await attachments.uploadImage(bottomBytes, 'image/png')
            const bottomName = basename(bottomSaved?.path ?? '')
            if (bottomName !== '') {
              previews.push({
                stage,
                evidenceId: evidence.id,
                label: relative,
                view: 'bottom',
                local: bottomShot,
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
  const saved = updateRound(room.id, current => {
    // 同一阶段可能有多份证据（并行）：只替换这份证据自己的预览，别把别人的删掉。
    current.previews = [
      ...(current.previews ?? []).filter(item => !(item.stage === stage && item.evidenceId === evidence.id)),
      ...references,
      ...previews,
    ]
    return { events: [] }
  })
  return (saved?.previews ?? [...references, ...previews]).filter(item => item.stage === stage)
}
