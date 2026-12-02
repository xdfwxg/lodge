import { isExecutor } from '../../../room-members.js'
import { evidenceView } from '../../../evidence.js'
// 工作室的状态守卫：状态是事实的投影，写入前对照事实和结构。
// 现在是影子模式（只记诊断，不拦）；影子一段都干净后，再把 strict 打开。

import { ROUND_STATUS, STAGE_STATE } from '../../../../../shared/states.js'
import { workStateOf } from '../../../work-state.js'

// stopped 不算终态：停下的一轮可以接回来，进行中的阶段就是接回来的位置。
// 把它当终态会让「停下 → 继续」这条正常路在影子里报一条假告警。
const TERMINAL = new Set([
  ROUND_STATUS.completed,
  ROUND_STATUS.rejected,
  ROUND_STATUS.failed,
  ROUND_STATUS.superseded,
])

// 卡住只有一个答案：work-state 的投影。这里只把“可交付阶段”这一层过滤出来。
export const stuckDeliverableStage = (room, { now = Date.now(), idleMs = 120_000, messages = [] } = {}) => {
  const state = workStateOf({ room, assignments: room?.assignments, messages, now, idleMs })
  if (state.stuck !== true || state.stage === null) return null
  return room?.stages?.[state.stage]?.kind === 'deliverable' ? state.stage : null
}

// 结构不变量：任何写者、任何入口写进来的房间都必须满足。
export const invariantViolations = room => {
  const out = []
  const stages = Array.isArray(room?.stages) ? room.stages : []
  const active = stages.filter(stage => stage?.state === STAGE_STATE.active)
  if (active.length > 1) out.push('同一轮有多个进行中的阶段')
  const status = room?.status ?? room?.workRound?.status ?? ''
  if (TERMINAL.has(String(status)) && active.length > 0) {
    out.push('轮次已经结束，但还有进行中的阶段')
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
  violations: invariantViolations(room),
  drift: projectionDrift(room, messages),
})
