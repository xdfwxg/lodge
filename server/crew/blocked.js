// 「这一步为什么停住、该怎么说」是一份数据，不是一串 if：
// 加一种停因只在 BLOCKED_REASON 里加一个值、在这里加一句话；
// 写它的地方只写 reason，怎么说、算不算“等人”，都只有这里说了算。
import { BLOCKED_REASON } from '../../shared/states.js'
import { memberDisplayName } from './members/labels.js'

const workerNamesOf = (room, blocked) => (
  (Array.isArray(blocked?.workers) ? blocked.workers : []).map(id => memberDisplayName(room, id)).join('、')
)

const COPY = {
  // 平台自己会继续：停的是那一位成员，不是整步。
  [BLOCKED_REASON['read-boundary']]: { human: false },
  [BLOCKED_REASON.timeout]: {
    human: true,
    label: ({ names }) => (names === '' ? '这一步超时了' : `${names}超时了`),
    detail: () => '再试一次，或者退回重做这一步。',
  },
  [BLOCKED_REASON.plan]: {
    human: true,
    label: () => '规划师还没给出方案',
    detail: () => '回一句“继续”，或把目标说清楚一点。',
  },
  [BLOCKED_REASON.setup]: {
    human: true,
    label: () => '组队没能开始',
    detail: () => '回一句“继续”再试一次；还不行就退回重来。',
  },
  [BLOCKED_REASON.boundary]: {
    human: true,
    label: () => '这一步改到了不该改的文件',
    detail: () => '再试一次，或者退回重做这一步。',
  },
  [BLOCKED_REASON['review-start']]: {
    human: true,
    label: () => '验收没能开始',
    detail: () => '结果已经好了，只是没送出去；回一句“继续”再试一次。',
  },
  [BLOCKED_REASON['check-stuck']]: {
    human: true,
    label: () => '同一条检查两次没跑绿',
    detail: () => '再退一次也不会变：改验收要求、换一条检查，或者退回重做这一步。',
  },
  [BLOCKED_REASON['rework-budget']]: {
    human: true,
    label: () => '这一步退回三次了',
    detail: () => '让成员继续改、换个更简单的做法，或者停下。',
  },
  [BLOCKED_REASON.unfixed]: {
    human: true,
    label: () => '这一步的结果没存下来',
    detail: () => '再试一次，或者退回重做这一步。',
  },
}

// 没登记的理由不当成“超时”去糊弄：如实说“停住了”，人仍然有退回重做的出路。
const UNKNOWN = {
  human: true,
  label: () => '这一步停住了',
  detail: () => '再试一次，或者退回重做这一步。',
}

export const blockedCopyOf = reason => COPY[reason] ?? (reason === undefined ? null : UNKNOWN)

// 停下来要人处理时返回一条能直接显示的信号；不需要人（或没停）返回 null。
export const blockedSignalOf = room => {
  const blocked = room?.blocked
  const entry = blockedCopyOf(blocked?.reason)
  if (entry === null || entry.human === false) return null
  const ctx = { room, blocked, names: workerNamesOf(room, blocked), command: blocked?.command }
  return {
    kind: 'blocked',
    stage: Number.isInteger(blocked?.stage) ? blocked.stage : null,
    label: entry.label(ctx),
    detail: entry.detail(ctx),
  }
}

export const BLOCKED_COPY_REASONS = Object.freeze(Object.keys(COPY))
