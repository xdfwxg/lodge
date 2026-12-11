// 一屏能读完的这一步：目标在岛上，这里只补“谁在做、在等谁、验到哪、谁验的、还剩什么风险”。
// 全部从服务端已经投影好的房间事实读，界面不另推一份。
import { stepHeadingAt } from '../../../../shared/step-label.js'

const nameOf = (members, id) => {
  const hit = (Array.isArray(members) ? members : []).find(member => member?.id === id)
  return typeof hit?.name === 'string' ? hit.name.trim() : ''
}

const clip = (text, max = 80) => (text.length > max ? `${text.slice(0, max)}…` : text)

// 判定文本常以“通过：”开头；简报里“最新”后面不需要再说一遍结论。
const cleanReason = text => String(text ?? '').replace(/^(?:通过|PASS|接受|同意)\s*[：:]\s*/i, '').trim()

// 最后一条已验证的事实：优先读最近一条通过判定（带理由和验的人）；
// 窗口里没有判定消息时，退到账本里最后一条已验的要求。
const lastVerifiedOf = (room, members) => {
  const verdicts = (Array.isArray(room?.messages) ? room.messages : [])
    .filter(message => message?.kind === 'verdict' && message?.meta?.pass === true)
  const latest = verdicts.at(-1)
  if (latest !== undefined) {
    const text = cleanReason(latest.meta?.judgment?.reason ?? latest.text ?? '')
    return {
      text: text === '' ? '' : clip(text),
      by: nameOf(members, latest.authorId),
      stage: Number.isInteger(latest.meta?.stage) ? latest.meta.stage : null,
    }
  }
  const verified = (Array.isArray(room?.verification?.obligations) ? room.verification.obligations : [])
    .filter(item => item?.state === 'verified')
  const last = verified.at(-1)
  return last === undefined
    ? null
    : { text: clip(String(last.label ?? '').trim()), by: '', stage: Number.isInteger(last.stage) ? last.stage : null }
}

// 逐条义务：只列还值得说的（没过、放行、待判、高风险），已验的留一句计数。
// “谁验的”只从真实判定里找：平台收据结清的条款没有验收员名字，就不编一个。
const obligationsOf = (room, verdicts, members) => {
  const verdictsWithJudgment = verdicts.filter(message => Array.isArray(message?.meta?.judgment?.judgments))
  const verifierOfClause = clauseId => {
    for (let at = verdictsWithJudgment.length - 1; at >= 0; at -= 1) {
      const message = verdictsWithJudgment[at]
      if (message.meta?.pass !== true) continue
      if (message.meta.judgment.judgments.some(item => item?.clauseId === clauseId)) {
        return nameOf(members, message.authorId)
      }
    }
    return ''
  }
  return (Array.isArray(room?.verification?.obligations) ? room.verification.obligations : [])
    .filter(item => item?.label !== '')
    .map(item => ({
      key: `${item.stage}:${item.clauseId ?? ''}`,
      label: String(item.label ?? '').trim(),
      state: item.state ?? 'open',
      risk: item.risk ?? 'normal',
      depth: item.depth ?? 'review',
      route: item.route ?? null,
      clauseId: item.clauseId ?? null,
      by: item.state === 'verified' && item.clauseId !== null ? verifierOfClause(item.clauseId) : '',
    }))
}

export const studioBriefOf = room => {
  if (room === null || room === undefined) return null
  if (room.modeCapabilities?.stages === false) return null
  const stages = Array.isArray(room.stages) ? room.stages : []
  const active = stages.findIndex(stage => stage?.state === 'active')
  const stage = active >= 0 ? stages[active] : null
  const step = stage === null
    ? ''
    : (stepHeadingAt(stages, active, { title: String(stage.title ?? '') }) || `第 ${active + 1} 步`)
  // 服务端投影了唯一下一步时只认它；没有时退回现场字段（旧快照/测试）。
  const action = room.nextAction?.active === true ? room.nextAction.action : null
  const busy = (Array.isArray(room.busyMembers) ? room.busyMembers : [])
    .map(id => nameOf(room.members, id))
    .filter(Boolean)
  const doing = action?.kind === 'queue'
    ? '平台在派发'
    : (action === null || action.kind === 'running') && busy.length > 0
      ? `${busy.join('、')}在做`
      : ''
  const waiting = action === null || action.kind === 'wait'
    ? (typeof room.wait?.label === 'string' ? room.wait.label.trim() : '')
    : ''
  const decision = action?.kind === 'card'
    ? (typeof room.pendingDecision?.title === 'string' && room.pendingDecision.title.trim() !== ''
      ? room.pendingDecision.title.trim()
      : String(room.needsYou?.label ?? '有一个决定等你拍板'))
    : action === null
      ? (room.pendingDecision?.status === 'open'
        ? (typeof room.pendingDecision.title === 'string' && room.pendingDecision.title.trim() !== ''
          ? room.pendingDecision.title.trim()
          : '有一个决定等你拍板')
        : (room.needsYou?.kind === 'decision' ? String(room.needsYou.label ?? '有一个决定等你拍板') : ''))
      : ''
  const counts = room.verification?.counts ?? null
  const last = lastVerifiedOf(room, room.members ?? [])
  const verdicts = (Array.isArray(room.messages) ? room.messages : [])
    .filter(message => message?.kind === 'verdict')
  const obligations = obligationsOf(room, verdicts, room.members ?? [])
  const brief = {
    step,
    doing,
    waiting,
    decision,
    counts,
    obligations,
    lastVerified: last?.text ?? '',
    verifiedBy: last?.by ?? '',
  }
  const visible = brief.step !== '' || brief.waiting !== '' || brief.decision !== '' ||
    (counts?.total ?? 0) > 0
  return visible ? brief : null
}
