import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensureDirInside } from '../../workspace/paths.js'

const normalizeClaimFile = value => String(value ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '')

// 认领：把这一步打算做的下一步和文件写进 .crew/claim.json，范围只认平台给的那份。
export const claimTask = ({ args, env }) => {
  const context = env.gateContext()
  if (context?.claim === undefined || context?.claim === null) {
    return { ok: false, text: '这一步不需要认领：规划和验收直接交判定或结果。' }
  }
  const dispatchId = typeof context.claim.dispatchId === 'string' ? context.claim.dispatchId.trim() : ''
  const claimId = String(args.claimId ?? '').trim()
  if (dispatchId !== '' && claimId !== dispatchId) {
    return { ok: false, text: `claimId 对不上这一次派发；用 .crew/gate-context.json 里的 claim.dispatchId：${dispatchId}` }
  }
  const next = String(args.next ?? '').trim()
  if (next === '') return { ok: false, text: '缺少 next：写你打算做的下一步。' }
  const raw = Array.isArray(args.files) ? args.files : []
  const files = [...new Set(raw.map(normalizeClaimFile)
    .filter(file => file !== '' && !file.startsWith('/') && !file.split('/').includes('..')))]
  if (files.length === 0) return { ok: false, text: '缺少 files：写你打算改的文件路径（相对仓库根）。' }
  const allowed = new Set((Array.isArray(context.claim.files) ? context.claim.files : []).map(normalizeClaimFile))
  const outside = files.filter(file => !allowed.has(file))
  if (outside.length > 0) {
    return { ok: false, text: `这些文件不在这一步的范围内：${outside.join('、')}。先调用 lodge_gate_request_scope 申请，或改回允许的文件。` }
  }
  try {
    // .crew 可能被换成指到工作区外的软链；认领也只写进这个工作区。
    const dir = ensureDirInside(env.cwd, join(env.cwd, '.crew'))
    const file = join(dir, 'claim.json')
    rmSync(file, { force: true })
    writeFileSync(file, JSON.stringify({
      claimId: claimId === '' ? dispatchId : claimId,
      dispatchId: dispatchId === '' ? null : dispatchId,
      stage: context.stage,
      next: next.slice(0, 500),
      files,
      at: Date.now(),
    }))
  } catch (error) {
    return { ok: false, text: `认领没能落盘：${String(error?.message ?? error).slice(0, 200)}` }
  }
  return {
    ok: true,
    text: `已认领第 ${Number(context.stage) + 1} 步：${next.slice(0, 80)}`,
    structured: {
      ok: true,
      kind: 'claim',
      claimId: claimId === '' ? dispatchId : claimId,
      stage: context.stage,
      files,
    },
  }
}
