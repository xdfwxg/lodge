import { rmSync } from 'node:fs'
import { basename, dirname, extname, join, relative } from 'node:path'
import { ensureDirInside } from '../../workspace/paths.js'
import { parseFacts, tailOf } from '../tool-env.js'

// 渲染和比较都只碰成员自己的工作区，执行器由基座声明；两个工具共享同一层沙箱边界。
export const renderImage = ({ args, env }) => {
  const source = env.workspacePath(args.source, { mustExist: true })
  if (source === null) return { ok: false, text: 'source 要是工作区里存在的文件，写相对路径。' }
  const ext = extname(source).toLowerCase()
  if (!['.svg', '.html', '.htm'].includes(ext)) {
    return { ok: false, text: 'render_image 只支持 .svg / .html / .htm。' }
  }
  const timeoutMs = Number.isInteger(args.timeoutMs)
    ? Math.min(120_000, Math.max(1_000, args.timeoutMs))
    : 120_000
  const width = Number.isInteger(args.width) ? Math.min(3840, Math.max(1, args.width)) : null
  const height = Number.isInteger(args.height) ? Math.min(3840, Math.max(1, args.height)) : null
  const scale = typeof args.scale === 'number' && args.scale >= 1 && args.scale <= 3 ? args.scale : null
  const background = typeof args.background === 'string' && args.background.trim() !== ''
    ? args.background.trim().slice(0, 20)
    : null
  const clip = Array.isArray(args.clip) && args.clip.length === 4 && args.clip.every(Number.isInteger)
    ? args.clip
    : null
  if (args.clip !== undefined && clip === null) return { ok: false, text: 'clip 要写成 [x, y, w, h] 四个整数。' }
  const stem = basename(source, ext)
  const outValue = typeof args.out === 'string' && args.out.trim() !== ''
    ? args.out.trim()
    : join('.lodge', 'preview', `${stem}.png`)
  const out = env.workspacePath(outValue)
  if (out === null) return { ok: false, text: 'out 要在工作区里，写相对路径。' }
  try {
    ensureDirInside(env.cwd, dirname(out))
  } catch {
    return { ok: false, text: '输出目录不在工作区里。' }
  }
  if (ext === '.svg') {
    const argv = [source, out]
    if (width !== null) argv.push('--width', String(width))
    if (height !== null) argv.push('--height', String(height))
    if (scale !== null) argv.push('--scale', String(scale))
    if (background !== null) argv.push('--background', background)
    if (clip !== null) argv.push('--clip', clip.join(','))
    argv.push('--json')
    // 输出位可能是成员换过的软链：先移除链接本身，再让基座写新文件。
    try { rmSync(out, { force: true }) } catch {}
    const sandboxed = env.sandboxRender(argv, timeoutMs)
    if (sandboxed === null) {
      // 工作区里的渲染器是成员可改的副本：不经过后台的受限执行，平台不直接跑它。
      return { ok: false, text: '后台服务的受限执行不可用，暂时渲染不了；先确认后台服务在运行。' }
    }
    if (sandboxed.error !== undefined) return { ok: false, text: `渲染失败：${sandboxed.error}` }
    const facts = sandboxed.facts
    if (facts?.ok !== true) return { ok: false, text: '渲染没有返回结果' }
    const relativeOut = relative(env.cwd, out)
    return {
      ok: true,
      text: `渲染好了：${relativeOut}`,
      structured: { ...facts, kind: 'image', out: relativeOut },
    }
  }
  const baseUrl = env.memberEnv().LODGE_BASE_URL
  if (typeof baseUrl !== 'string' || baseUrl === '') {
    return { ok: false, text: '这台机器没有声明基座地址，HTML 渲染不了。' }
  }
  // 多文件设计稿由基座先内联本地资源；页面仍从 data: 打开，不出网。
  // 输出位可能是成员换过的软链：先移除链接本身，再让基座写新文件。
  try { rmSync(out, { force: true }) } catch {}
  const payload = {
    file: source,
    out,
    roots: [env.cwd],
    timeoutMs,
    bundle: true,
    ...(width === null ? {} : { width }),
    ...(height === null ? {} : { height }),
    ...(scale === null ? {} : { scale }),
    ...(background === null ? {} : { background }),
    ...(clip === null ? {} : { clip }),
  }
  const captured = env.postCapture(baseUrl, payload, timeoutMs)
  if (captured.status === 0) return { ok: false, text: `渲染失败：${captured.error ?? '基座连不上'}` }
  if (captured.status !== 200) return { ok: false, text: `渲染失败：${tailOf(captured.body)}` }
  const facts = parseFacts(captured.body)
  if (facts === null || facts.out === null || facts.out === undefined) {
    return { ok: false, text: `渲染没有产出图：${facts?.reason ?? '未知原因'}` }
  }
  const relativeOut = relative(env.cwd, facts.out)
  return {
    ok: true,
    text: `渲染好了：${relativeOut}`,
    structured: { ...facts, kind: 'image', out: relativeOut },
  }
}

export const compareImages = ({ args, env }) => {
  const a = env.workspacePath(args.a, { mustExist: true })
  const b = env.workspacePath(args.b, { mustExist: true })
  if (a === null || b === null) return { ok: false, text: 'a 和 b 都要是工作区里存在的 PNG，写相对路径。' }
  const outValue = typeof args.out === 'string' && args.out.trim() !== '' ? args.out.trim() : null
  const out = outValue === null ? null : env.workspacePath(outValue)
  if (outValue !== null && out === null) return { ok: false, text: 'out 要在工作区里，写相对路径。' }
  if (out !== null) {
    try {
      ensureDirInside(env.cwd, dirname(out))
    } catch {
      return { ok: false, text: '差异图目录不在工作区里。' }
    }
  }
  const threshold = Number.isInteger(args.threshold) ? Math.min(255, Math.max(0, args.threshold)) : 0
  const argv = ['compare', a, b, '--threshold', String(threshold)]
  if (out !== null) argv.push('--out', out)
  argv.push('--json')
  if (out !== null) {
    try { rmSync(out, { force: true }) } catch {}
  }
  const sandboxed = env.sandboxRender(argv, 120_000)
  if (sandboxed === null) {
    return { ok: false, text: '后台服务的受限执行不可用，暂时比较不了；先确认后台服务在运行。' }
  }
  if (sandboxed.error !== undefined) return { ok: false, text: `比较失败：${sandboxed.error}` }
  const facts = sandboxed.facts
  if (facts?.ok !== true) return { ok: false, text: '比较没有返回结果' }
  return {
    ok: true,
    text: `比较完成：${facts.changed}/${facts.total} 个像素不同（${(facts.ratio * 100).toFixed(2)}%）。`,
    structured: { ...facts, ...(out === null ? {} : { out: relative(env.cwd, out) }) },
  }
}
