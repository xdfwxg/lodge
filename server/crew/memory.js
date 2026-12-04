import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { judgmentOf, verdictPassed } from '../../shared/judgment.js'
import { progressOf } from '../../shared/progress.js'
import { stripAttachmentTags } from '../../shared/attachments.js'
import { normalizeContract } from '../../shared/contract.js'
import { MEMORY_STATUS } from '../../shared/states.js'
import { redactSecrets } from '../../shared/secrets.js'

// 房间记忆：只从已交付房间追加事实，人工审核后才对新房间可见；不接收模型写入。
const MAX_RECORD_BYTES = 16 * 1024
const MAX_FILE_BYTES = 1024 * 1024
const MAX_ENTRIES = 200

const clip = (value, max) => {
  const text = redactSecrets(value).trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

const SECRET_FILE = /(^|\/)\.env(\.|$)|\.pem$|\.key$/i

const workspaceOf = room => {
  const path = typeof room?.sourceRepo === 'string' && room.sourceRepo !== '' ? room.sourceRepo : room?.repoPath
  return typeof path === 'string' && path !== '' ? resolve(path) : ''
}

export const memoryKeyFor = room => {
  const path = workspaceOf(room)
  return path === '' ? '' : createHash('sha256').update(path).digest('hex').slice(0, 24)
}

const recordOf = (room, messages) => {
  const ordered = Array.isArray(messages) ? messages : []
  const conclusion = [...ordered].reverse().find(message => message.kind === 'conclusion')
  const lastVerdict = [...ordered].reverse().find(message => message.kind === 'verdict')
  const conclusionText = lastVerdict === undefined
    ? conclusion?.text ?? room.name ?? ''
    : judgmentOf(lastVerdict)?.reason || lastVerdict.text || conclusion?.text || room.name
  const files = [...new Set(ordered.flatMap(message => (
    Array.isArray(message.meta?.changedFiles) ? message.meta.changedFiles : []
  )))].filter(file => !SECRET_FILE.test(file)).slice(0, 12).map(file => clip(file, 100))
  // 上次为什么被退回，是下一个人最该知道的取舍；只留最近两条。
  const rejections = ordered
    .filter(message => message.kind === 'verdict' && !verdictPassed(message))
    .slice(-2)
    .map(message => ({
      stage: Number.isInteger(message.meta?.stage) ? message.meta.stage : null,
      reason: clip(judgmentOf(message)?.reason ?? message.meta?.reason ?? message.text, 300),
    }))
    .filter(item => item.reason !== '')
  // 合同也进记忆：同类任务第二次做时，规划师能沿用上一版的条款、例子和边界，
  // 而不是从零再写一份。只存规范化后的合同，不存审批过程或事实日志。
  const normalizedContract = normalizeContract(room.plan?.contract ?? null)
  const contract = normalizedContract === null
    ? null
    : {
      ...normalizedContract,
      ...(Number.isInteger(room.plan?.contract?.revision) ? { revision: room.plan.contract.revision } : {}),
      ...(typeof room.plan?.contract?.hash === 'string' && room.plan.contract.hash !== ''
        ? { hash: room.plan.contract.hash }
        : {}),
    }
  return {
    version: 1,
    kind: 'memory',
    roomId: room.id,
    roomName: clip(room.name, 120),
    goal: clip(stripAttachmentTags(room.goal), 500),
    conclusion: clip(conclusionText, 1000),
    ...(contract === null ? {} : { contract }),
    stages: (Array.isArray(room.stages) ? room.stages : []).slice(0, 10).map(stage => ({
      title: clip(stage.title, 80),
      state: stage.state,
    })),
    files,
    rejections,
    progress: (() => {
      const progress = progressOf(room, ordered)
      return {
        done: progress.done.map(stage => clip(stage.title, 80)),
        remaining: progress.remaining.map(stage => clip(stage.title, 80)),
        next: progress.next === null ? null : clip(progress.next, 120),
      }
    })(),
    commit: typeof room.completedCommit === 'string' && room.completedCommit !== ''
      ? room.completedCommit
      : (typeof room.workspaceHead === 'string' && room.workspaceHead !== '' ? room.workspaceHead : null),
    commitSource: typeof room.completedCommit === 'string' && room.completedCommit !== ''
      ? 'room'
      : (typeof room.workspaceHead === 'string' && room.workspaceHead !== '' ? 'workspace-head' : null),
    completedAt: Number.isFinite(room.completedAt) ? room.completedAt : Date.now(),
    verdict: lastVerdict === undefined
      ? null
      : {
        pass: verdictPassed(lastVerdict),
        reason: clip(judgmentOf(lastVerdict)?.reason ?? lastVerdict.text, 500),
      },
    source: { kind: 'room', roomId: room.id },
  }
}

const readState = file => {
  const memories = new Map()
  const reviews = new Map()
  if (!existsSync(file)) return { memories, reviews }
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.trim() === '') continue
    try {
      const value = JSON.parse(line)
      if (value === null || typeof value !== 'object') continue
      if (value.kind === 'review' && typeof value.memoryId === 'string') {
        reviews.set(value.memoryId, { decision: value.decision, at: value.at ?? 0 })
      } else if (typeof value.roomId === 'string') {
        memories.set(value.roomId, value)
      }
    } catch {}
  }
  return { memories, reviews }
}

const statusOf = (memoryId, reviews) => {
  const decision = reviews.get(memoryId)?.decision
  if (decision === 'approve') return MEMORY_STATUS.approved
  if (decision === 'reject') return MEMORY_STATUS.rejected
  if (decision === 'delete') return MEMORY_STATUS.deleted
  return MEMORY_STATUS.draft
}

const visibleEntry = (entry, reviews) => ({
  ...entry,
  status: statusOf(entry.roomId, reviews),
  reviewedAt: reviews.get(entry.roomId)?.at ?? null,
})

export const createRoomMemory = ({ root }) => {
  const fileFor = room => {
    const key = memoryKeyFor(room)
    return key === '' ? null : join(root, `${key}.jsonl`)
  }

  const list = ({ room, limit = 20 }) => {
    const file = fileFor(room)
    if (file === null) return []
    const size = Math.max(1, Math.min(MAX_ENTRIES, Number(limit) || 20))
    const { memories, reviews } = readState(file)
    return [...memories.values()]
      // 同一个工作区可能先后住过几间房：面板只列这间房自己的记录，
      // 别的房的 approved 条目走 shared()（那是项目级复用，有明确入口）。
      .filter(entry => entry.roomId === room?.id)
      .filter(entry => statusOf(entry.roomId, reviews) !== MEMORY_STATUS.deleted)
      .slice(-size)
      .reverse()
      .map(entry => visibleEntry(entry, reviews))
  }

  const shared = ({ room, sourceRepo = '', limit = 3 }) => {
    const target = room ?? (sourceRepo === '' ? null : { sourceRepo })
    const file = target === null ? null : fileFor(target)
    if (file === null) return []
    const { memories, reviews } = readState(file)
    const size = Math.max(1, Math.min(10, Number(limit) || 3))
    return [...memories.values()]
      .filter(entry => statusOf(entry.roomId, reviews) === MEMORY_STATUS.approved)
      .slice(-size)
      .reverse()
      .map(entry => ({
        roomId: entry.roomId,
        goal: entry.goal,
        conclusion: entry.conclusion,
        files: Array.isArray(entry.files) ? entry.files : [],
        rejections: Array.isArray(entry.rejections) ? entry.rejections : [],
        completedAt: entry.completedAt,
        ...(entry.contract === null || entry.contract === undefined ? {} : { contract: entry.contract }),
      }))
  }

  const appendRoom = ({ room, messages = [] }) => {
    if (room === null || typeof room !== 'object' || room.demo === true) return { ok: false, reason: 'demo' }
    const file = fileFor(room)
    if (file === null) return { ok: false, reason: 'no-workspace' }
    const { memories } = readState(file)
    if (memories.has(room.id)) return { ok: true, duplicate: true }
    if (memories.size >= MAX_ENTRIES) return { ok: false, reason: 'limit' }
    const record = recordOf(room, messages)
    const line = `${JSON.stringify(record)}\n`
    const bytes = Buffer.byteLength(line)
    if (bytes > MAX_RECORD_BYTES) return { ok: false, reason: 'record-too-large' }
    if (existsSync(file) && statSync(file).size + bytes > MAX_FILE_BYTES) return { ok: false, reason: 'file-too-large' }
    try {
      mkdirSync(root, { recursive: true })
      appendFileSync(file, line)
      return { ok: true, record }
    } catch (error) {
      return { ok: false, reason: String(error?.message ?? error) }
    }
  }

  // 删除是真删：重写文件把这条和它的评审记录一起去掉，不追加一行墓碑。
  // 记忆里有模型看过的结论和文件清单，用户点“删除”就该在磁盘上消失。
  const compactOut = (file, memoryId) => {
    const { memories, reviews } = readState(file)
    const kept = [...memories.values()].filter(entry => entry.roomId !== memoryId)
    const keptIds = new Set(kept.map(entry => entry.roomId))
    const lines = [
      ...kept.map(entry => JSON.stringify(entry)),
      ...[...reviews.entries()]
        .filter(([id]) => keptIds.has(id))
        .map(([id, value]) => JSON.stringify({ kind: 'review', memoryId: id, decision: value.decision, at: value.at })),
    ]
    const temp = `${file}.tmp`
    writeFileSync(temp, lines.length === 0 ? '' : `${lines.join('\n')}\n`)
    renameSync(temp, file)
  }

  const review = ({ room, memoryId, decision }) => {
    if (!['approve', 'reject', 'delete'].includes(decision)) return { ok: false, reason: 'invalid' }
    const file = fileFor(room)
    if (file === null) return { ok: false, reason: 'no-workspace' }
    const { memories } = readState(file)
    if (typeof memoryId !== 'string' || !memories.has(memoryId)) return { ok: false, reason: 'not_found' }
    if (decision === 'delete') {
      try {
        compactOut(file, memoryId)
        return { ok: true, entries: list({ room }) }
      } catch (error) {
        return { ok: false, reason: String(error?.message ?? error) }
      }
    }
    const line = `${JSON.stringify({ kind: 'review', memoryId, decision, at: Date.now() })}\n`
    const bytes = Buffer.byteLength(line)
    if (existsSync(file) && statSync(file).size + bytes > MAX_FILE_BYTES) return { ok: false, reason: 'file-too-large' }
    try {
      mkdirSync(root, { recursive: true })
      appendFileSync(file, line)
      return { ok: true, entries: list({ room }) }
    } catch (error) {
      return { ok: false, reason: String(error?.message ?? error) }
    }
  }

  // 房间删了，它写进工作区记忆文件的那条也删掉（同文件里别的房的记录不动）。
  const removeRoom = ({ room }) => {
    const file = fileFor(room)
    if (file === null || !existsSync(file)) return { ok: true, removed: 0 }
    const { memories } = readState(file)
    if (!memories.has(room.id)) return { ok: true, removed: 0 }
    try {
      compactOut(file, room.id)
      return { ok: true, removed: 1 }
    } catch (error) {
      return { ok: false, reason: String(error?.message ?? error) }
    }
  }

  return { appendRoom, list, shared, review, removeRoom }
}
