import { isExecutor } from '../../../room-members.js'
import { evidenceView } from '../../../evidence.js'
// 工作室的状态守卫：状态是事实的投影，写入前对照事实和结构。
// 默认 strict（写坏就拒绝）；排查时 LODGE_STATE_GUARD=shadow 只记诊断、不拦。

import { ROUND_STATUS, STAGE_STATE } from '../../../../../shared/states.js'

// stopped 不算终态：停下的一轮可以接回来，进行中的阶段就是接回来的位置。
// 把它当终态会让「停下 → 继续」这条正常路在影子里报一条假告警。
const TERMINAL = new Set([
  ROUND_STATUS.completed,
  ROUND_STATUS.rejected,
  ROUND_STATUS.failed,
  ROUND_STATUS.superseded,
])

// 结构不变量：任何写者、任何入口写进来的房间都必须满足。
export const invariantViolations = (room, messages = []) => {
  const out = []
  const stages = Array.isArray(room?.stages) ? room.stages : []
  const active = stages.filter(stage => stage?.state === STAGE_STATE.active)
  if (active.length > 1) out.push('同一轮有多个进行中的阶段')
  const status = room?.status ?? room?.workRound?.status ?? ''
  if (TERMINAL.has(String(status)) && active.length > 0) {
    out.push('轮次已经结束，但还有进行中的阶段')
  }
  // 义务是派发的单位：每个 open 义务必须有 owner，同一语义键只能有一个 open 实例。
  const obligations = Array.isArray(room?.workRound?.obligations)
    ? room.workRound.obligations
    : (Array.isArray(room?.obligations) ? room.obligations : [])
  const open = obligations.filter(item => item?.state === 'open' || item?.state === 'assigned')
  const seenKeys = new Set()
  for (const obligation of open) {
    if (typeof obligation?.ownerMemberId !== 'string' || obligation.ownerMemberId === '') {
      out.push(`义务 ${obligation?.id ?? ''} 没有 owner`)
    }
    const key = `${obligation?.semanticKey ?? obligation?.id ?? ''}:${obligation?.attempt ?? 1}`
    if (seenKeys.has(key)) out.push(`义务 ${key} 同时有两个 open 实例`)
    seenKeys.add(key)
  }
  // 交付时每条契约要求都要有通过的判定；缺一条就是交付链断了。
  if (String(status) === ROUND_STATUS.completed) {
    if (open.length > 0) out.push(`轮次已经完成，但还有 ${open.length} 个 open 义务`)
    const outcomes = Array.isArray(room?.plan?.contract?.outcomes) ? room.plan.contract.outcomes : []
    const passedStages = new Set((Array.isArray(messages) ? messages : [])
      .filter(message => message?.kind === 'verdict' && message.meta?.pass === true)
      .map(message => message.meta?.stage ?? 0))
    for (const outcome of outcomes) {
      const owners = stages
        .map((stage, index) => (Array.isArray(stage?.clauseIds) && stage.clauseIds.includes(outcome.id) ? index : null))
        .filter(index => index !== null)
      if (owners.length === 0) {
        out.push(`交付时契约要求 ${outcome.id} 没有落到任何阶段`)
        continue
      }
      if (!owners.some(index => passedStages.has(index))) {
        out.push(`交付时契约要求 ${outcome.id} 没有通过的判定`)
      }
    }
  }
  const planStages = Array.isArray(room?.plan?.stages) ? room.plan.stages : []
  if (planStages.length > 0) {
    const titles = new Set(stages.map(stage => stage?.title))
    for (const stage of planStages) {
      if (typeof stage?.title === 'string' && stage.title !== '' && !titles.has(stage.title)) {
        out.push(`方案阶段「${stage.title}」没有落到轮次状态里`)
      }
    }
  }
  const leads = (room?.members ?? []).filter(member => member?.role === 'lead' || member?.roleKind === 'planner')
  if (leads.length > 1) out.push('房间有多个规划师')
  if (room?.workspace?.capabilities?.desktop === true) {
    const executors = (room?.members ?? []).filter(isExecutor)
    if (executors.length > 1) out.push('电脑工作区有多位执行官')
  }
  return out
}

// 影子投影：从消息里的事实推「这一步到底有没有结果/复核对得上」。
// 只查能从事实直接证明的偏差，不复制复核逻辑；先当诊断用。
export const projectionDrift = (room, messages = []) => {
  const drift = []
  const stages = Array.isArray(room?.stages) ? room.stages : []
  const facts = Array.isArray(messages) ? messages : []
  const view = evidenceView(facts)
  const hasEvidence = index => view.forStage(index) !== undefined
  for (const [index, stage] of stages.entries()) {
    if (stage?.kind !== 'deliverable' || stage?.state !== STAGE_STATE.passed) continue
    if (!hasEvidence(index)) {
      drift.push(`第 ${index + 1} 步「${stage.title ?? ''}」已通过，但时间线里没有这一步的结果证据`)
    }
  }
  return drift
}

export const studioFindings = ({ room, messages = [] }) => ({
  violations: invariantViolations(room, messages),
  drift: projectionDrift(room, messages),
})
