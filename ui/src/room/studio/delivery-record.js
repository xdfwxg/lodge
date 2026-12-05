// 交付记录：把房间里的目标、步骤、证据、结论压成一份能带走的 Markdown。
// 只读房间记录，不重算业务判断；没有的记录就省略，不补想象。
import { judgmentOf } from '../../../../shared/judgment.js'
import { stripAttachmentTags } from '../../../../shared/attachments.js'
import { idleDelivered } from '../../../../shared/room-status.js'
import { stepLabelAt, stepTitleOf } from '../../../../shared/step-label.js'

const line = value => String(value ?? '').replace(/\s+/g, ' ').trim()
const when = ts => {
  if (typeof ts !== 'number' || ts <= 0) return ''
  const date = new Date(ts)
  const pad = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
const nameOf = (members, id) => (members ?? []).find(member => member.id === id)?.name ?? id ?? '成员'

const stageRows = room => (room.stages ?? []).map((stage, index) => {
  const status = stage.state === 'passed' ? '已完成' : stage.state === 'active' ? '进行中' : '未开始'
  const deliverable = typeof stage.deliverable === 'string' && stage.deliverable !== ''
    ? ` · 交付：${line(stage.deliverable)}`
    : ''
  return `${index + 1}. ${line(stepTitleOf(stage.title))} — ${status}${deliverable}`
})

const resultRows = room => (room.messages ?? [])
  .filter(message => message.kind === 'evidence' && message.meta?.kind === 'result')
  .map(message => {
    const files = Array.isArray(message.meta?.changedFiles) ? message.meta.changedFiles : []
    const text = line(message.meta?.resultText).slice(0, 200)
    const step = stepLabelAt(room.stages, message.meta?.stage ?? 0) || '这一步'
    return `- ${step}：${files.length === 0 ? '有结果' : files.map(file => `\`${line(file)}\``).join('、')}${text === '' ? '' : ` · ${text}`}`
  })

const verdictRows = room => (room.messages ?? [])
  .filter(message => message.kind === 'verdict')
  .map(message => {
    const stageIndex = message.meta?.stage ?? 0
    const stage = stepLabelAt(room.stages, stageIndex) || '这一步'
    const pass = message.meta?.pass === true ? '通过' : '不通过'
    const judgment = judgmentOf(message)
    const text = line(judgment?.reason || String(message.text ?? '').split('\n')[0])
      .replace(/^\s*(?:(?:PASS|REJECT)\b|不通过|通过)[：:\s-]*/i, '')
      .slice(0, 200)
    const covered = Array.isArray(judgment?.coverage) && judgment.coverage.length > 0
      ? ` · 核对了 ${judgment.coverage.length} 条要求`
      : message.meta?.coverageMissing === true ? ' · 没有逐条核对' : ''
    return `- ${stage}：${pass} · ${nameOf(room.members, message.authorId)}${text === '' ? '' : ` · ${text}`}${covered}`
  })

// 交付记录里的运行限制：只写平台交回的事实，不重算、不补。
const boundaryRows = room => (room.messages ?? [])
  .filter(message => message.kind === 'evidence' && message.meta?.kind === 'result')
  .flatMap(message => {
    const grant = message.meta?.grant
    if (grant === null || typeof grant !== 'object') return []
    const parts = [grant.work === 'read-write' ? '只写这个包' : '只能读']
    parts.push(grant.network === 'none' ? '不出网' : grant.network === 'proxy' ? '只走代理' : '可出网')
    const gaps = Array.isArray(grant.capabilities?.gaps) ? grant.capabilities.gaps : []
    if (gaps.length > 0) parts.push(`${gaps.length} 项保护不完整：${gaps.map(gap => gap.label ?? gap.id).join('、')}`)
    return [`- ${stepLabelAt(room.stages, message.meta?.stage ?? 0) || '这一步'}：${parts.join(' · ')}`]
  })

// 越界事实：平台在回合里报上来的拒绝，原话照抄；没有就不写。
const denialRows = room => (room.messages ?? [])
  .filter(message => message.meta?.kind === 'denial')
  .map(message => `- ${line(message.text)}`)

const fileRows = room => {
  const files = new Set()
  for (const message of room.messages ?? []) {
    for (const file of message.meta?.changedFiles ?? []) files.add(file)
    for (const file of message.meta?.files ?? []) files.add(file)
  }
  return [...files]
}

export const deliveryRecord = room => {
  if (room === null || room === undefined) return ''
  const delivered = idleDelivered(room)
  const completedAt = room.completedAt ?? room.archivedAt ?? null
  const blocks = [
    `# ${line(room.name) || '房间交付记录'}`,
    '',
    `目标：${line(stripAttachmentTags(room.goal))}`,
    `状态：${delivered ? '已交付' : room.archivedAt ? '已归档' : room.state === 'active' ? '进行中' : room.state === 'paused' ? '已暂停' : room.state === 'stopped' ? '已停止' : '空闲中'}`,
    completedAt === null ? '' : `完成时间：${when(completedAt)}`,
    room.independenceLabel === undefined || room.independenceLabel === '' ? '' : `复核方式：${room.independenceLabel}`,
    '',
    '## 步骤',
    ...stageRows(room),
    '',
    '## 结果',
    ...(resultRows(room).length > 0 ? resultRows(room) : ['- 没有记录结果']),
    '',
    '## 验收',
    ...(verdictRows(room).length > 0 ? verdictRows(room) : ['- 没有验收结论']),
    '',
    '## 运行限制',
    ...(boundaryRows(room).length > 0 ? boundaryRows(room) : ['- 没有记录运行限制']),
    '',
    ...(denialRows(room).length > 0
      ? ['## 越界', ...denialRows(room), '']
      : []),
    '## 交付',
    ...(fileRows(room).length > 0 ? fileRows(room).map(file => `- ${file}`) : ['- 没有记录交付文件']),
    room.branch === undefined || room.branch === '' ? '' : `分支：${room.branch}`,
    room.completedCommit === undefined || room.completedCommit === null || room.completedCommit === '' ? '' : `提交：${room.completedCommit}`,
  ]
  return blocks.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n'
}

export const downloadDeliveryRecord = room => {
  const text = deliveryRecord(room)
  if (text === '') return false
  if (typeof document === 'undefined' || typeof URL === 'undefined') return false
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  const safe = (line(room.name) || 'room').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 60)
  anchor.href = url
  anchor.download = `${safe}.md`
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
  return true
}
