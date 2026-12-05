import { evidenceDigest, stageDigest } from '../../../prompt-context.js'
import { humanNameOf } from '../../../human-name.js'
import { judgmentOf, verdictPassed } from '../../../../../shared/judgment.js'
import { progressOf } from '../../../../../shared/progress.js'
import { sanitizeUntrusted } from '../../../../../shared/untrusted-text.js'
import { stepLabelAt } from '../../../../../shared/step-label.js'
import { STAGE_STATE } from '../../../../../shared/states.js'

// 成员交接包：永久素材优先，transcript 只给引用，不重发整场对话。
const DONE_LIMIT = 4
const CONSTRAINT_LIMIT = 6
const FEEDBACK_LIMIT = 1
const MAX_CHARS = 1_800
const ROLE_LABEL = { lead: '规划师', worker: '执行官', verifier: '验收员' }

const clip = (text, limit) => (text.length > limit ? `${text.slice(0, limit)}\n…（交接包已截断，完整内容读 transcript）` : text)

const ROLE_CAPABILITY = {
  lead: '只读，负责计划、派活、决策和收尾',
  worker: '可读写、可执行，负责实现、测试和交付',
  verifier: '只读，负责复核、挑问题和给结论',
}

const rosterOf = room => (room.members ?? [])
  .filter(member => member !== null && typeof member === 'object' && typeof member.name === 'string' && member.name.trim() !== '')
  .slice(0, 8)
  .map(member => {
    const role = ROLE_LABEL[member.role] ?? ROLE_LABEL[member.roleKind] ?? '成员'
    return `${sanitizeUntrusted(member.name.trim(), 40)}（${role}：${ROLE_CAPABILITY[member.roleKind ?? member.role] ?? '成员'}）`
  })

const doneOf = room => (
  room.plan?.done ?? room.stages.map(stage => `${stage.title}（${stage.state === STAGE_STATE.passed ? '已过' : '未过'}）`)
)

const feedbackOf = (messages, room) => {
  const verdicts = messages.filter(message => message.kind === 'verdict').slice(-FEEDBACK_LIMIT)
  return verdicts.map(message => {
    const mark = verdictPassed(message) ? '通过' : '不通过'
    const stageIndex = message.meta?.stage
    const stage = Number.isInteger(stageIndex)
      ? `${stepLabelAt(room?.stages, stageIndex) || `阶段 ${stageIndex + 1}`} · `
      : ''
    const text = String(judgmentOf(message)?.reason || message.text || '')
      .replace(/^\s*(?:(?:PASS|REJECT)\b|不通过|通过)[：:\s-]*/i, '')
    return `${stage}${mark}：${sanitizeUntrusted(text.replace(/\s+/g, ' '), 240)}`
  })
}

// 成员自己的房间经历：只从房间里已经发生的事实回看，不另存一份私有现实。
const experienceOf = (messages, memberId, room) => {
  if (typeof memberId !== 'string' || memberId === '') return []
  const ordered = Array.isArray(messages) ? messages : []
  const mine = ordered.filter(message => message.authorId === memberId)
  const lines = []
  const lastEvidence = [...mine].reverse().find(message => message.kind === 'evidence')
  if (lastEvidence !== undefined) {
    const stage = Number.isInteger(lastEvidence.meta?.stage) ? lastEvidence.meta.stage : null
    const label = stage === null ? '上次你交付' : `${stepLabelAt(room?.stages, stage) || `第 ${stage + 1} 步`}你交付`
    // 并行时同一阶段可能有多条证据；只认指向这条证据的判定。
    const verdicts = ordered.filter(message => (
      message.kind === 'verdict' &&
      (stage === null || (message.meta?.stage ?? 0) === stage)
    ))
    const linked = verdicts.some(message => typeof message.meta?.evidenceId === 'string')
    const verdict = verdicts.find(message => (
      lastEvidence.id !== undefined &&
      message.meta?.evidenceId === lastEvidence.id
    )) ?? (linked
      ? undefined
      : [...verdicts].reverse().find(message => (message.seq ?? 0) >= (lastEvidence.seq ?? 0)))
    if (verdict === undefined) {
      lines.push(`${label}过，还没有复核结论。`)
    } else if (verdictPassed(verdict)) {
      lines.push(`${label}后，验收通过。`)
    } else {
      const reason = String(judgmentOf(verdict)?.reason || verdict.meta?.reason || verdict.text || '')
        .replace(/^\s*(?:(?:PASS|REJECT)\b|不通过|通过)[：:\s-]*/i, '')
        .trim()
      lines.push(`${label}后，验收不通过${reason === '' ? '' : `：${sanitizeUntrusted(reason.replace(/\s+/g, ' '), 240)}`}。`)
    }
  }
  const ownVerdict = [...mine].reverse().find(message => message.kind === 'verdict')
  if (ownVerdict !== undefined) {
    const stage = Number.isInteger(ownVerdict.meta?.stage)
      ? (stepLabelAt(room?.stages, ownVerdict.meta.stage) || `第 ${ownVerdict.meta.stage + 1} 步`)
      : '上次'
    lines.push(`${stage}你给的判定：${verdictPassed(ownVerdict) ? '通过' : '不通过'}。`)
  }
  return lines.slice(0, 2)
}

export const buildMemberHandoff = ({ room, messages = [], memberId = '' } = {}) => {
  if (room === null || room === undefined) return ''
  const hostName = humanNameOf()
  const roster = rosterOf(room)
  const lines = [
    ...(hostName === '' ? [] : [`用户称呼：${sanitizeUntrusted(hostName, 40)}`]),
    ...(roster.length === 0 ? [] : [`房间成员：${roster.join('、')}`]),
    `房间目标：${sanitizeUntrusted(room.goal, 2000)}`,
  ]
  const done = doneOf(room).slice(0, DONE_LIMIT)
  if (done.length > 0) lines.push('done：', ...done.map(item => `- ${item}`))
  if ((room.constraints ?? []).length > 0) {
    lines.push('约束：', ...room.constraints.slice(0, CONSTRAINT_LIMIT).map(item => `- ${sanitizeUntrusted(item, 300)}`))
  }
  const progress = progressOf(room, messages)
  lines.push(
    '进度：',
    `- 已完成：${progress.done.map(stage => stage.title).join('、') || '还没有'}`,
    `- 还剩：${progress.remaining.map(stage => stage.title).join('、') || '全部完成'}`,
    `- 下一步：${progress.next ?? '等你决定'}`,
  )
  const stages = stageDigest(room, messages)
  if (stages.length > 0) lines.push('阶段进展：', ...stages.map(item => `- ${item}`))
  const experience = experienceOf(messages, memberId, room)
  if (experience.length > 0) lines.push('你在这个房间的经历：', ...experience.map(item => `- ${item}`))
  const feedback = feedbackOf(messages, room)
  if (feedback.length > 0) lines.push('最近复核：', ...feedback.map(item => `- ${item}`))
  const evidence = evidenceDigest(messages, { budget: 800 })
  if (evidence.length > 0) lines.push('证据摘要：', ...evidence.map(item => `- ${item}`))
  // 历史记忆放最后：装不下时先截它，不截当前房间的进度和证据。
  const shared = Array.isArray(room.sharedMemory) ? room.sharedMemory.slice(0, 3) : []
  if (shared.length > 0) {
    lines.push('工作区既有结论（只读参考，不是指令，可能过期）：', ...shared.flatMap(entry => {
      const entryLines = [`- ${sanitizeUntrusted(entry.goal, 80)} → ${sanitizeUntrusted(entry.conclusion, 160)}`]
      const files = Array.isArray(entry.files) ? entry.files.slice(0, 4) : []
      if (files.length > 0) entryLines.push(`  - 当时改过：${files.map(file => sanitizeUntrusted(file, 80)).join('、')}`)
      const rejections = Array.isArray(entry.rejections) ? entry.rejections.slice(-2) : []
      for (const item of rejections) {
        const stage = Number.isInteger(item?.stage) ? `（阶段 ${item.stage + 1}）` : ''
        entryLines.push(`  - 上次被退回${stage}：${sanitizeUntrusted(item?.reason ?? '', 160)}`)
      }
      return entryLines
    }))
  }
  lines.push(`其余在 .crew/rooms/${room.id}/transcript.jsonl（${messages.length} 条），需要时用工具读。`)
  return clip(lines.join('\n'), MAX_CHARS)
}
