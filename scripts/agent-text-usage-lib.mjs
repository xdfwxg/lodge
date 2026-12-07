// Agent 读的文字也该有据可查：哪些文件真的被读过，哪些只是躺在仓库里。
// 只看工具活动里的 read；自动加载的 CLAUDE.md/AGENTS.md/注入型技能看不出来，
// 这部分单独标成 auto，不能拿“没人打开”下结论。
import { readdirSync, statSync } from 'node:fs'
import { isAbsolute, join, normalize, relative } from 'node:path'

const SKIP_DIRS = new Set(['.git', '.data', 'node_modules', 'dist', 'build', 'target', 'evals/results'])
const ROOT_FILES = new Set(['CLAUDE.md', 'AGENTS.md', 'Lodge.md'])
const AUTO_LOADED = /(^|\/)(CLAUDE|AGENTS)\.md$/i
// 参考文档是给人（和写代码的 agent）看的，不注入房间成员；读活动只作参考，不能按“没读”删。
const REFERENCE = /(^|\/)(?:Lodge\.md|docs\/)/i

const walk = (root, dir, out) => {
  let entries = []
  try {
    entries = readdirSync(join(root, dir), { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const rel = dir === '' ? entry.name : `${dir}/${entry.name}`
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(rel) || SKIP_DIRS.has(entry.name)) continue
      walk(root, rel, out)
      continue
    }
    if (!entry.isFile()) continue
    if (isAgentText(rel)) out.push(rel)
  }
}

export const isAgentText = rel => {
  const path = rel.replaceAll('\\', '/')
  if (ROOT_FILES.has(path)) return true
  if (path.startsWith('docs/') && path.endsWith('.md')) return true
  if (path.includes('.cursor/rules/')) return true
  if (path.endsWith('SKILL.md') && (path.startsWith('skills/') || path.startsWith('.claude/skills/'))) return true
  return false
}

export const isAutoLoaded = rel => {
  const path = rel.replaceAll('\\', '/')
  if (REFERENCE.test(path)) return false
  return AUTO_LOADED.test(path) || path.startsWith('skills/') || path.includes('.cursor/rules/')
}

export const kindOfAgentText = rel => (REFERENCE.test(rel.replaceAll('\\', '/')) ? 'reference' : 'instruction')

// 仓库里所有 agent-facing 文字，带字节数；自动加载的标出来。
export const agentTextFilesOf = root => {
  const out = []
  walk(root, '', out)
  return out
    .map(rel => {
      let bytes = 0
      try {
        bytes = statSync(join(root, rel)).size
      } catch {}
      return { path: rel, bytes, autoLoaded: isAutoLoaded(rel), kind: kindOfAgentText(rel) }
    })
    .sort((left, right) => right.bytes - left.bytes)
}

const clean = value => normalize(String(value ?? '').replaceAll('\\', '/')).replace(/^\.\//, '')

// 活动里的 target 可能是房间副本里的绝对路径；按已知根换成仓库相对路径。
export const relativeReadOf = (target, roots = []) => {
  const raw = String(target ?? '').trim()
  if (raw === '') return null
  for (const root of roots) {
    if (typeof root !== 'string' || root === '') continue
    const rel = clean(relative(root, raw))
    if (rel !== '' && !rel.startsWith('..') && !rel.startsWith('/')) return rel
  }
  const rel = clean(raw)
  return rel.startsWith('..') || isAbsolute(rel) ? null : rel
}

export const readEventsOf = (messages, roots = []) => {
  const events = []
  for (const message of Array.isArray(messages) ? messages : []) {
    const meta = message?.meta ?? {}
    if (message?.kind !== 'activity' || meta.action !== 'read') continue
    const path = relativeReadOf(meta.target, roots)
    if (path === null || path === '') continue
    events.push({ path, roomId: message.roomId ?? null, ts: Number(message.ts) || null })
  }
  return events
}

// 每个文件被读了几次、来自几间房、最后一次什么时候；自动加载的文件不参与“从未打开”的判断。
export const usageReportOf = ({ files = [], reads = [] }) => {
  const byPath = new Map(files.map(file => [file.path, { ...file, reads: 0, rooms: new Set(), lastAt: null }]))
  for (const event of reads) {
    const row = byPath.get(event.path)
    if (row === undefined) continue
    row.reads += 1
    if (event.roomId !== null) row.rooms.add(event.roomId)
    if (event.ts !== null && (row.lastAt === null || event.ts > row.lastAt)) row.lastAt = event.ts
  }
  return [...byPath.values()]
    .map(row => ({
      ...row,
      rooms: row.rooms.size,
      status: row.autoLoaded ? 'auto' : row.reads > 0 ? 'opened' : 'never',
    }))
    .sort((left, right) => (
      Number(right.status === 'never') - Number(left.status === 'never') ||
      right.bytes - left.bytes
    ))
}
