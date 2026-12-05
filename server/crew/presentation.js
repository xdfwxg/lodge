import { humanNameOf } from './human-name.js'
import { roomAttention } from './attention.js'
import { independenceLabel } from './digest.js'
import { capabilitiesFor } from './rooms/kinds.js'
import { roomPresentationOfRoom } from './rooms/kinds.js'
import { stripAttachmentTags } from '../../shared/attachments.js'
import { prDraftOf } from '../../shared/pr-draft.js'
import { workStateOf } from './work-state.js'
import { currentWaitOf } from './waits.js'

// 房间事件与状态查询共用同一份投影，UI 不再自己重算业务状态和独立性文案。
const publicBody = body => {
  if (body === undefined || body === null) return body
  const { ref, roomRef, sessionRef, ...rest } = body
  return rest
}

// 外层只看到房间、成员和交付；基座房间、身体地址和隐藏消息留在适配层。
export const presentRoom = (room, messages = [], assignments = []) => {
  const {
    chatRoom,
    chatHost,
    hiddenBaseMessages,
    webhook,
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
  const baseDelivery = presentation?.deliveryOf?.(view, messages) ?? null
  const prDraft = baseDelivery === null ? null : prDraftOf(view, messages, baseDelivery)
  const delivery = baseDelivery === null ? null : { ...baseDelivery, prDraft }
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
    independenceLabel: independenceLabel(room),
    delivery,
    prDraft,
    issues: presentation?.issuesOf?.(view, messages) ?? [],
    retro: presentation?.retroOf?.(view, messages) ?? null,
  }
}
