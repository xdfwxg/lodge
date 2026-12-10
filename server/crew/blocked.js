// 「这一步为什么停住、该怎么说」是一份数据，不是一串 if：
// 加一种停因只在 BLOCKED_REASON 里加一个值、在这里加一句话；
// 写它的地方只写 reason，怎么说、算不算“等人”，都只有这里说了算。
import { BLOCKED_REASON } from '../../shared/states.js'
import { memberDisplayName } from './members/labels.js'

const workerNamesOf = (room, blocked) => (
  (Array.isArray(blocked?.workers) ? blocked.workers : []).map(id => memberDisplayName(room, id)).join('、')
)

const filesTextOf = blocked => (Array.isArray(blocked?.files) ? blocked.files : [])
  .filter(Boolean)
  .slice(0, 5)
  .join('、')

// 一张表、两个读者：人看 label/detail，引擎看 engine（下一回合能执行的那句话）。
// 只在“重派给同一位成员”时渲染；不是它的事，或者没有可执行的下一步，就不写。
const COPY = {
  // 平台自己会继续：停的是那一位成员，不是整步。
  [BLOCKED_REASON['read-boundary']]: {
    human: false,
    engine: ({ blocked, room, memberId }) => {
      const members = Array.isArray(blocked?.members) ? blocked.members : []
      if (members.length > 0 && !members.includes(memberId)) return ''
      const names = members.map(id => memberDisplayName(room, id)).filter(name => name !== '').join('、')
      return `上一回合${names === '' ? '' : `（${names}）`}读了别人的工作副本被停下。这一回合只看自己的副本；别人的结果用交接里的证据。`
    },
  },
  [BLOCKED_REASON.timeout]: {
    human: true,
    label: ({ names }) => (names === '' ? '这一步超时了' : `${names}超时了`),
    detail: () => '再试一次，或者退回重做这一步。',
    engine: ({ blocked, memberId }) => {
      const workers = Array.isArray(blocked?.workers) ? blocked.workers : []
      if (workers.length > 0 && !workers.includes(memberId)) return ''
      return '上一回合到时间了，没有交回。把长命令或整段工作拆小，先把做完的部分交回。'
    },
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
    engine: ({ blocked, memberId }) => {
      // 只有回合中途被写边界停下、并且是这位成员的事，才需要这一句；
      // 交回时的退回有自己的文案，不在这里重复。
      if (blocked?.source !== 'turn') return ''
      if (blocked?.memberId !== undefined && blocked.memberId !== memberId) return ''
      const files = filesTextOf(blocked)
      if (files === '') return ''
      return `上一回合改了工作包之外的文件被停下：${files}。这一回合只写工作包里的文件；要改它们，先用 request_scope 申请，申请不到就写进交回摘要，让规划师另外安排。`
    },
  },
  // 交付自身的 blocker（包外改动、证明无效）：验收通过了也不能收口，让人看到能处理的那一句。
  [BLOCKED_REASON.delivery]: {
    human: true,
    label: () => '这一步的交付没能收口',
    detail: ({ blocked }) => String(blocked?.text ?? '') || '再试一次，或者退回重做这一步。',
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
  // 缺口/例子反复交给规划师改契约还收不了口：再改一版也不会变，交给人。
  [BLOCKED_REASON['contract-budget']]: {
    human: true,
    label: () => '验收要求和交付一直对不上',
    detail: () => '验收员已经指出三次，规划师也改过三版：换一种验收方式，或者退回重做这一步。',
  },
  // 验收员通过了，但交付的检查区分不了这次改动；平台的自动收口不能替谁改检查。
  [BLOCKED_REASON['proof-weak']]: {
    human: true,
    label: () => '这一步的检查区分不了改动',
    detail: () => '检查在改动前也通过。再试一次让成员换一条能撞改动的检查，或者退回重做这一步。',
    // 重派时执行官能自己换检查：这句话给它，不用先等人点一下。
    engine: () => '上一个结果被卡住：证明在改动前也通过，绑不住这次改动。这一回合换一条在改动前会失败的检查再交回；如果这一步本来就不改变行为，在交回摘要里说明。',
  },
  [BLOCKED_REASON['proof-supplement']]: {
    human: true,
    label: () => '补交时没有交回检查',
    detail: () => '平台要过一次补交，这一次没有交回；再试一次，或者退回重做这一步。',
  },
  // 收口这一拍缺平台该读到的事实：不是谁干错了活，但这一步没法继续。
  [BLOCKED_REASON.facts]: {
    human: true,
    label: () => '这一步没能继续',
    detail: () => '还缺这一步要用的内容；补齐后再试一次，或者退回重做这一步。',
  },
  [BLOCKED_REASON.completion]: {
    human: true,
    label: () => '这一轮还不能交付',
    detail: ({ blocked }) => String(blocked?.text ?? '') || '还有事情没处理完；看一下最后这一步的交接，再继续。',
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

// 引擎这一侧的那句话：只给“重派同一位成员、且它下一步能因此改做法”的停因。
// 没有可执行下一步的停因（检查卡死、重做预算用完）不写，免得把过程话塞进提示词。
export const engineNoteOf = ({ blocked, room = null, memberId = '' } = {}) => {
  const entry = blocked?.reason === undefined ? null : COPY[blocked.reason]
  if (entry?.engine === undefined) return ''
  return entry.engine({ blocked, room, memberId }) ?? ''
}
