// 工作室的业务命令目录：谁、在什么房间状态、对哪种阶段做什么，只在这里写一遍。
// 入口（人、规划师、验收回合）只负责取参数和写副作用，状态/角色判断都问这张表。
// 拒绝必须带原因；同一个原因不换词，产品文案按命令写在这张表里。
import { ROOM_STATE, ROUND_EVENT, ROUND_STATUS, STAGE_STATE, roundTransitionOf } from './states.js'

export const COMMAND_BY = Object.freeze({ YOU: 'you', LEAD: 'lead', SYSTEM: 'system' })

const ACTIVE = [STAGE_STATE.active]
const DELIVERABLE = ['deliverable']
const DECISION = ['decision']

// transition 只描述“允许之后状态怎么变”，给矩阵测试和模拟器用；真正的副作用还在入口里。
export const STUDIO_COMMANDS = Object.freeze([
  {
    id: 'submit_plan',
    actions: ['plan.submit'],
    by: [COMMAND_BY.LEAD],
    room: [ROOM_STATE.active],
    kind: DECISION,
    state: ACTIVE,
    transition: { stage: STAGE_STATE.passed },
    copy: { missing: '没有这一步', kind: '这里不是收方案的一步', state: '这一步不在等方案', room: '先让房间继续，再提交方案', role: '只有规划师能提交方案' },
  },
  {
    id: 'verify',
    actions: ['review.verify'],
    by: [COMMAND_BY.YOU],
    room: [ROOM_STATE.active],
    kind: DELIVERABLE,
    state: ACTIVE,
    transition: {},
    copy: { missing: '没有这一步', kind: '这个阶段不是交付型', state: '这个阶段不在待验收状态', room: '这一轮已经结束，不能再发起复核', role: '只有人能发起复核' },
  },
  {
    id: 'accept',
    actions: ['stage.accept'],
    by: [COMMAND_BY.YOU, COMMAND_BY.SYSTEM],
    room: [ROOM_STATE.active],
    kind: ['deliverable', 'decision'],
    state: ACTIVE,
    // 签掉这一步；下一步（如果有）接着开始。
    transition: { stage: STAGE_STATE.passed, next: STAGE_STATE.active },
    copy: { missing: '没有这一步', kind: '这一步不能签收', state: '这一步已经不在等你确认了', room: '先让房间继续，再确认这一步', role: '这一步不能由这个身份确认' },
  },
  {
    id: 'rework',
    actions: ['stage.rework'],
    by: [COMMAND_BY.YOU],
    room: [ROOM_STATE.active],
    kind: DELIVERABLE,
    state: ACTIVE,
    requires: ['idle-room', 'review-idle'],
    transition: {},
    copy: { missing: '没有这一步', kind: '这一步不能重做', state: '这一步现在不需要重做', room: '先让房间继续，再重做这一步', role: '只有人能要求重做', busy: '房间还有回合在跑；先等这一回合结束', review: '验收员还在看，等结论出来再继续' },
  },
  {
    id: 'retry',
    actions: ['stage.retry'],
    by: [COMMAND_BY.YOU],
    room: [ROOM_STATE.active],
    kind: DELIVERABLE,
    state: ACTIVE,
    requires: ['idle-room'],
    transition: {},
    copy: { missing: '没有这一步', kind: '这一步不能重试', state: '这一步现在不需要重试', room: '先让房间继续，再重试这一分支', role: '只有人能要求重试', busy: '房间还有回合在跑；先等这一回合结束' },
  },
  {
    id: 'rewind',
    actions: ['stage.rewind'],
    by: [COMMAND_BY.YOU, COMMAND_BY.LEAD],
    // 已交付的房间也能退回：人只事后否决，结果摆出来之后才看得清要不要重做。
    room: [ROOM_STATE.active, ROOM_STATE.idle],
    kind: ['deliverable', 'decision'],
    state: [STAGE_STATE.active, STAGE_STATE.passed],
    requires: ['idle-room', 'review-idle'],
    // 退回这一步；后面的步骤全部重来。
    transition: { stage: STAGE_STATE.active, after: STAGE_STATE.pending },
    copy: { missing: '没有这一步', kind: '只有步骤能退回', state: '这一步还没开始，不能退回', room: '先让房间继续，再退回这一步', role: '这一步不能由这个身份退回', busy: '房间还有回合在跑；先等这一回合结束', review: '验收员还在看，等结论出来再继续' },
  },
  {
    id: 'resolve_merge',
    actions: ['merge.resolve'],
    by: [COMMAND_BY.YOU],
    room: [ROOM_STATE.active],
    kind: DELIVERABLE,
    state: ACTIVE,
    requires: 'merge-conflict',
    transition: {},
    copy: { missing: '没有这一步', kind: '这一步不能合并', state: '这一步现在不需要合并', room: '先让房间继续，再合并', role: '只有人能确认合并结果', requires: '这一步没有等你处理的合并冲突' },
  },
  {
    id: 'start_round',
    actions: ['round.start'],
    by: [COMMAND_BY.YOU],
    room: [ROOM_STATE.active, ROOM_STATE.idle],
    kind: null,
    state: null,
    requires: 'no-active-round',
    transition: {},
    copy: { missing: '', kind: '', state: '', room: '先让工作室继续，再开新一轮', requires: '这一轮还没结束；先停下或作废这一轮', role: '只有人能开新一轮' },
  },
  {
    id: 'stop_round',
    actions: ['round.stop'],
    // 规划师可以建议停；评测/平台也可以真的停同一轮，身份不同、状态条件相同。
    by: [COMMAND_BY.LEAD, COMMAND_BY.SYSTEM],
    // 停/继续看的是轮次状态：状态转移只问 ROUND_TRANSITIONS。
    event: ROUND_EVENT.stop,
    kind: null,
    state: null,
    transition: {},
    copy: { missing: '', kind: '', state: '', round: '这一轮已经停了', role: '只有规划师能停这一轮' },
  },
  {
    id: 'reject_plan',
    actions: ['round.reject'],
    by: [COMMAND_BY.YOU, COMMAND_BY.SYSTEM],
    room: [ROOM_STATE.active],
    event: ROUND_EVENT.reject,
    kind: null,
    state: null,
    transition: {},
    copy: { missing: '', kind: '', state: '', room: '这一轮已经结束', round: '这一轮已经结束', role: '这个身份不能拒绝这一轮' },
  },
  {
    id: 'fail_round',
    actions: ['round.fail'],
    by: [COMMAND_BY.SYSTEM],
    room: [ROOM_STATE.active],
    event: ROUND_EVENT.fail,
    kind: null,
    state: null,
    transition: {},
    copy: { missing: '', kind: '', state: '', room: '这一轮已经结束', round: '这一轮已经结束', role: '只有平台能标记失败' },
  },
  {
    id: 'supersede_round',
    actions: ['round.supersede'],
    by: [COMMAND_BY.YOU, COMMAND_BY.SYSTEM],
    room: [ROOM_STATE.active],
    event: ROUND_EVENT.supersede,
    kind: null,
    state: null,
    transition: {},
    copy: { missing: '', kind: '', state: '', room: '这一轮已经结束', round: '这一轮已经结束', role: '这个身份不能换掉这一轮' },
  },
  {
    id: 'resume_round',
    actions: ['round.resume'],
    by: [COMMAND_BY.LEAD],
    event: ROUND_EVENT.resume,
    kind: null,
    state: null,
    transition: {},
    copy: { missing: '', kind: '', state: '', round: '这一轮没有停着', role: '只有规划师能接着做' },
  },
  // 系统侧动作：和人的命令共用同一张表，入口不再各判一次房间/阶段状态。
  {
    id: 'submit_work',
    actions: ['work.submit'],
    by: [COMMAND_BY.SYSTEM],
    room: [ROOM_STATE.active],
    kind: DELIVERABLE,
    state: ACTIVE,
    transition: {},
    copy: { missing: '没有这一步', kind: '这一步不收工作结果', state: '这一步已经不在等结果', room: '这一轮已经结束，不能再交回', role: '只有执行官能交回结果' },
  },
  {
    id: 'submit_verdict',
    actions: ['verdict.submit'],
    by: [COMMAND_BY.SYSTEM],
    room: [ROOM_STATE.active],
    kind: DELIVERABLE,
    state: ACTIVE,
    transition: {},
    copy: { missing: '没有这一步', kind: '这一步不收判定', state: '这一步已经不在等判定', room: '这一轮已经结束，判定不再生效', role: '只有验收员能交判定' },
  },
  {
    id: 'request_review',
    actions: ['review.request'],
    by: [COMMAND_BY.YOU, COMMAND_BY.SYSTEM],
    room: [ROOM_STATE.active],
    kind: DELIVERABLE,
    state: ACTIVE,
    transition: {},
    wait: ['room-paused'],
    copy: { missing: '没有这一步', kind: '这个阶段不是交付型', state: '这个阶段不在待验收状态', room: '这一轮已经结束，不能再发起复核', role: '这个身份不能发起复核', wait: '房间在暂停中，恢复后再复核' },
  },
  {
    id: 'dispatch',
    actions: ['dispatch'],
    by: [COMMAND_BY.SYSTEM],
    round: [ROUND_STATUS.active],
    kind: DELIVERABLE,
    state: ACTIVE,
    transition: {},
    // 队列到点执行：房间在等人或暂停时推迟，不跟人抢。
    wait: ['room-paused', 'question', 'decision'],
    copy: { missing: '没有这一步', kind: '这一步不能派活', state: '这一步已经不在等派活', round: '这一轮已经结束', room: '这一轮已经结束', role: '只有平台能派活', wait: '房间在等人，稍后再派' },
  },
  {
    id: 'ask_decision',
    actions: ['decision.ask'],
    by: [COMMAND_BY.LEAD],
    kind: null,
    state: null,
    room: [ROOM_STATE.active],
    transition: {},
    requires: 'clear-card',
    copy: { missing: '没有这一步', room: '这一轮已经结束', role: '只有规划师能开决策卡', requires: '已经有一张卡在等你处理' },
  },
  {
    id: 'ask_question',
    actions: ['question.ask'],
    by: [COMMAND_BY.LEAD],
    kind: null,
    state: null,
    room: [ROOM_STATE.active],
    transition: {},
    requires: 'clear-card',
    copy: { missing: '没有这一步', room: '这一轮已经结束', role: '只有规划师能提问', requires: '已经有一张卡在等你处理' },
  },
  {
    id: 'answer_decision',
    actions: ['decision.answer'],
    by: [COMMAND_BY.YOU],
    kind: null,
    state: null,
    room: [ROOM_STATE.active],
    transition: {},
    requires: 'open-decision',
    copy: { missing: '没有这一步', room: '这一轮已经结束', role: '只有人能回答', requires: '现在没有等你决定的卡' },
  },
  {
    id: 'answer_question',
    actions: ['question.answer'],
    by: [COMMAND_BY.YOU],
    kind: null,
    state: null,
    room: [ROOM_STATE.active],
    transition: {},
    requires: 'open-question',
    copy: { missing: '没有这一步', room: '这一轮已经结束', role: '只有人能回答', requires: '现在没有等你的问题' },
  },
  {
    id: 'approve_contract',
    actions: ['contract.approve'],
    by: [COMMAND_BY.YOU],
    kind: null,
    state: null,
    room: [ROOM_STATE.active],
    transition: {},
    requires: 'contract-pending',
    copy: { missing: '没有这一步', room: '这一轮已经结束', role: '只有人能批准', requires: '合同不在等你批准' },
  },
  {
    id: 'amend_acceptance',
    actions: ['acceptance.amend'],
    by: [COMMAND_BY.LEAD],
    kind: null,
    state: null,
    room: [ROOM_STATE.active],
    transition: {},
    copy: { missing: '没有这一步', room: '这一轮已经结束', role: '只有规划师能改契约' },
  },
  {
    id: 'submit_decision',
    actions: ['planner.decide'],
    by: [COMMAND_BY.LEAD],
    kind: null,
    state: null,
    room: [ROOM_STATE.active],
    transition: {},
    copy: { missing: '没有这一步', room: '这一轮已经结束', role: '只有规划师能提交决定' },
  },
  {
    id: 'request_scope',
    actions: ['scope.request'],
    by: [COMMAND_BY.SYSTEM],
    room: [ROOM_STATE.active],
    kind: DELIVERABLE,
    state: ACTIVE,
    transition: {},
    copy: { missing: '没有这一步', kind: '这一步不能扩包', state: '这一步已经不在跑', room: '这一轮已经结束', role: '这个身份不能扩包' },
  },
  {
    id: 'interrupt',
    actions: ['round.interrupt'],
    by: [COMMAND_BY.YOU],
    kind: null,
    state: null,
    room: [ROOM_STATE.active],
    transition: {},
    copy: { missing: '没有这一步', room: '房间没有在跑', role: '只有人能停下' },
  },
])

const TABLE = new Map(STUDIO_COMMANDS.map(command => [command.id, command]))

// 动作名只写在命令行里；这张映射由表派生，不再是第二份清单。
export const COMMAND_ACTIONS = Object.freeze(
  Object.fromEntries(STUDIO_COMMANDS.flatMap(command => (
    command.actions.map(action => [action, command.id])
  ))),
)

const inList = (list, value) => list === null || list === undefined || list.includes(value)

// 返回 { code, reason, text, wait? } 或 null。code 给入口当业务错误码（invalid / conflict）；
// reason 是机器可读的停因，队列据此决定丢弃还是推迟；wait 表示“现在不行、不是错的”。
export const commandRefusal = ({ command, room, by = COMMAND_BY.YOU, stageIndex = null, roundId = null, params = {} }) => {
  const row = TABLE.get(command)
  if (row === undefined) return { code: 'invalid', reason: 'unknown', text: '没有这个命令' }
  const stage = Number.isInteger(stageIndex) ? room?.stages?.[stageIndex] : null
  if (row.kind !== null && Number.isInteger(stageIndex) && stage === undefined) {
    return { code: 'invalid', reason: 'missing', text: row.copy.missing }
  }
  if (!row.by.includes(by)) return { code: 'conflict', reason: 'role', text: row.copy.role }
  if (row.round !== undefined) {
    const roundStatus = room?.workRound?.status ?? room?.status ?? null
    if (!row.round.includes(roundStatus)) return { code: 'conflict', reason: 'round', text: row.copy.round }
  }
  // 生命周期命令不另抄状态：直接问唯一的轮次转移表。
  if (row.event !== undefined && roundTransitionOf(room?.workRound?.status ?? null, row.event) === null) {
    return { code: 'conflict', reason: 'round', text: row.copy.round }
  }
  // 队列里的旧动作带着当时的轮次：换了一轮就不能再执行。
  if (typeof roundId === 'string' && roundId !== '' &&
    typeof room?.workRound?.id === 'string' && room.workRound.id !== roundId) {
    return { code: 'conflict', reason: 'round-changed', text: '这一轮已经换过了' }
  }
  // 等人/暂停不是错误：声明了 wait 的动作推迟执行，其余动作照常按拒绝处理。
  if (Array.isArray(row.wait)) {
    if (row.wait.includes('room-paused') && room?.state !== ROOM_STATE.active) {
      return { code: 'conflict', reason: 'room-paused', text: row.copy.wait, wait: true }
    }
    if (row.wait.includes('decision') && room?.pendingDecision?.status === 'open') {
      return { code: 'conflict', reason: 'waiting-decision', text: row.copy.wait, wait: true }
    }
    if (row.wait.includes('question') && typeof room?.openQuestion === 'string' && room.openQuestion.trim() !== '') {
      return { code: 'conflict', reason: 'waiting-question', text: row.copy.wait, wait: true }
    }
  }
  if (row.room !== undefined && !inList(row.room, room?.state)) {
    return { code: 'conflict', reason: 'room', text: row.copy.room }
  }
  if (row.kind !== null) {
    // 没有阶段维度的命令（停/继续）不看阶段号，缺一步不算它的错。
    if (stage === null || stage === undefined) return { code: 'invalid', reason: 'missing', text: row.copy.missing }
    if (!row.kind.includes(stage.kind)) return { code: 'invalid', reason: 'kind', text: row.copy.kind }
    // 已经过了的阶段对“确认”是幂等成功，由入口自己处理；这里只判断能不能进入。
    if (!row.state.includes(stage.state)) return { code: 'conflict', reason: 'state', text: row.copy.state }
  }
  const requirements = row.requires === undefined
    ? []
    : (Array.isArray(row.requires) ? row.requires : [row.requires])
  for (const requirement of requirements) {
    if (requirement === 'merge-conflict' && room?.mergeConflict?.stage !== stageIndex) {
      return { code: 'conflict', reason: 'requires', text: row.copy.requires }
    }
    if (requirement === 'clear-card') {
      const busy = (typeof room?.openQuestion === 'string' && room.openQuestion.trim() !== '') ||
        room?.pendingDecision?.status === 'open'
      if (busy) return { code: 'conflict', reason: 'requires', text: row.copy.requires }
    }
    if (requirement === 'open-decision' && room?.pendingDecision?.status !== 'open') {
      return { code: 'conflict', reason: 'requires', text: row.copy.requires }
    }
    if (requirement === 'open-question' && !(typeof room?.openQuestion === 'string' && room.openQuestion.trim() !== '')) {
      return { code: 'conflict', reason: 'requires', text: row.copy.requires }
    }
    if (requirement === 'contract-pending' && room?.workRound?.contractApproval !== 'pending') {
      return { code: 'conflict', reason: 'requires', text: row.copy.requires }
    }
    // 房间还有回合在跑：人不能和正在工作的成员抢这一步。
    if (requirement === 'idle-room' && params?.allowBusy !== true &&
      Array.isArray(room?.busyMembers) && room.busyMembers.length > 0) {
      return { code: 'conflict', reason: 'busy', text: row.copy.busy ?? row.copy.requires }
    }
    // 复核还在跑：等结论出来再继续，别把正在看的判定作废。
    if (requirement === 'review-idle' && params?.reviewBusy === true) {
      return { code: 'conflict', reason: 'review', text: row.copy.review ?? row.copy.requires }
    }
    // 同一间房只有一轮；上一轮还在跑时不开第二轮。
    if (requirement === 'no-active-round' &&
      typeof room?.activeRoundId === 'string' && room.activeRoundId !== '') {
      return { code: 'conflict', reason: 'active-round', text: row.copy.requires }
    }
  }
  return null
}

// 矩阵与随机序列测试用：把一条被允许的命令落到房间上。
export const applyTransition = ({ command, room, stageIndex = null }) => {
  const row = TABLE.get(command)
  if (row === undefined || room?.stages === undefined) return room
  const next = structuredClone(room)
  if (row.transition.stage !== undefined && Number.isInteger(stageIndex)) {
    next.stages[stageIndex].state = row.transition.stage
    if (row.transition.after !== undefined) {
      for (let at = stageIndex + 1; at < next.stages.length; at += 1) {
        next.stages[at].state = row.transition.after
      }
    }
    if (row.transition.next !== undefined) {
      const target = next.stages.findIndex(stage => stage.state === STAGE_STATE.pending)
      if (target >= 0) next.stages[target].state = row.transition.next
    }
  }
  return next
}
