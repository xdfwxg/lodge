import { humanNameOf } from './human-name.js'
import { roomAttention } from './attention.js'
import { independenceLabel } from './digest.js'
import { capabilitiesFor } from './rooms/kinds.js'
import { roomPresentationOfRoom } from './rooms/kinds.js'
import { stripAttachmentTags } from '../../shared/attachments.js'
import { prDraftOf } from '../../shared/pr-draft.js'
import { workStateOf } from './work-state.js'
import { currentWaitOf } from './waits.js'
import { roomItemsOf } from './items.js'
import { contractViewOf } from './contract-view.js'
import { receiptSummariesOf } from './check-receipts.js'
import { factsGapsOf } from './facts-missing.js'
import { GOAL_STATUS, ROUND_STATUS } from '../../shared/states.js'

// 轮次状态是执行事实，goal 状态是它的读模型；界面只读这一份。
const GOAL_STATUS_BY_ROUND = {
  [ROUND_STATUS.planning]: GOAL_STATUS.open,
  [ROUND_STATUS.active]: GOAL_STATUS.open,
  [ROUND_STATUS.completed]: GOAL_STATUS.done,
  [ROUND_STATUS.rejected]: GOAL_STATUS.blocked,
  [ROUND_STATUS.failed]: GOAL_STATUS.blocked,
  [ROUND_STATUS.stopped]: GOAL_STATUS.blocked,
  [ROUND_STATUS.superseded]: GOAL_STATUS.cancelled,
}

const goalStateOf = (room, projection = null) => {
  if (projection !== null && typeof projection === 'object' && typeof projection.id === 'string') {
    return {
      id: projection.id,
      roomId: projection.roomId ?? room.id,
      title: stripAttachmentTags(projection.title ?? ''),
      status: projection.status ?? GOAL_STATUS.open,
      startedAt: projection.startedAt ?? null,
      completedAt: projection.completedAt ?? null,
    }
  }
  const round = room?.workRound ?? null
  if (round === null) return null
  return {
    id: round.goalId ?? round.id,
    roomId: room.id,
    title: stripAttachmentTags(round.goal ?? room.goal ?? ''),
    status: GOAL_STATUS_BY_ROUND[round.status] ?? GOAL_STATUS.open,
    startedAt: round.startedAt ?? null,
    completedAt: round.completedAt ?? null,
  }
}

// 房间事件与状态查询共用同一份投影，UI 不再自己重算业务状态和独立性文案。
const publicBody = body => {
  if (body === undefined || body === null) return body
  const { ref, roomRef, sessionRef, ...rest } = body
  return rest
}

// 外层只看到房间、成员和交付；基座房间、身体地址和隐藏消息留在适配层。
export const presentRoom = (room, messages = [], assignments = [], events = []) => {
  const {
    chatRoom,
    chatHost,
    hiddenBaseMessages,
    webhook,
    goalProjection = null,
    ...visibleRoom
  } = room
  // 附件标记只给模型看；界面和生成出来的标题都不该带着它。
  const presentation = roomPresentationOfRoom(room)
  const host = presentation?.hostOf?.(room) ?? null
  const visible = {
    ...visibleRoom,
    humanName: humanNameOf() || undefined,
    goal: stripAttachmentTags(room.goal),
    members: (presentation?.membersOf?.(room) ?? room.members ?? []).map(member => ({ ...member, body: publicBody(member.body) })),
    hostLabel: typeof host?.displayName === 'string' ? host.displayName : '',
  }
  const projection = presentation?.projectWork?.(room, assignments) ?? null
  const view = {
    ...visible,
    ...(projection ?? {}),
    // 交接列表是停因和“平台还有没有活”的输入：presentRoom 造出来的房间永远带着它，
    // 哪怕这一轮一条交接都没有——缺字段和“没有交接”必须是两件事。
    assignments: Array.isArray(assignments) ? assignments : [],
  }
  const attention = roomAttention(view, messages)
  // 「这一刻在等谁、有没有人动、算不算卡住」只给一个答案：界面、停因和事件都读它。
  const workState = workStateOf({ room: view, assignments: view.assignments, messages })
  // 「在等谁、等什么」只有一份：人卡和平台等待都从这一条读。
  const wait = currentWaitOf(view)
  // 交付卡只拿这一轮的收据摘要；完整输出留在 check.receipt 事实里，不随房间状态到处搬。
  const deliveryInput = {
    ...view,
    receipts: receiptSummariesOf(events, { roundId: view.workRound?.id ?? view.activeRoundId ?? '' }),
  }
  const baseDelivery = presentation?.deliveryOf?.(deliveryInput, messages) ?? null
  const prDraft = baseDelivery === null ? null : prDraftOf(view, messages, baseDelivery)
  const delivery = baseDelivery === null ? null : { ...baseDelivery, prDraft }
  const goalState = goalStateOf(view, goalProjection)
  return {
    ...view,
    // 令牌是凭证，只留在库里；界面和事件流只看到“开没开”，路径由 webhook 动作当场给。
    webhook: { enabled: typeof webhook?.token === 'string' && webhook.token !== '' },
    revision: room.version ?? 1,
    attention,
    needsYou: attention[0] ?? null,
    workState,
    wait,
    modeCapabilities: capabilitiesFor(room.roomType),
    goalState,
    // 合同视图只读 task.package / check.receipt；放在共享投影里，状态快照和实时事件天然一致。
    contract: contractViewOf({ room: view, events }),
    // 缺事实的指标只从事件算：这一轮缺过几次、最后一次缺什么，不另存状态。
    factGaps: factsGapsOf(events, { roundId: view.workRound?.id ?? view.activeRoundId ?? '' }),
    items: roomItemsOf({ room: { ...view, goalState }, messages, events, delivery }),
    independenceLabel: independenceLabel(room),
    delivery,
    prDraft,
    issues: presentation?.issuesOf?.(view, messages) ?? [],
    retro: presentation?.retroOf?.(view, messages) ?? null,
  }
}
