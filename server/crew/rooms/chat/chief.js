// 主房间的薄幕僚长只读一张表：其他房间此刻是什么状态、在等谁、最后结论。
// 只交平台已有的投影（stopOf / statusOf / 结论），不重算，也不给整段对话。
import { PLANNER_DECISION_KIND, ROOM_STATE } from '../../../../shared/states.js'
import { needWord } from '../../../../shared/product-copy.js'
import { sanitizeUntrusted } from '../../../../shared/untrusted-text.js'
import { stripAttachmentTags } from '../../../../shared/attachments.js'
import { INTERNAL_PROMPT_MARKER } from '../../internal-prompts.js'
import { stopOf } from '../../stop.js'
import { conclusionOf, statusOf } from './linked.js'

const MAX_NAME = 40
const MAX_CONCLUSION = 120
const MAX_MESSAGES = 40

const clip = (text, limit) => {
  const value = String(text ?? '')
    .replace(INTERNAL_PROMPT_MARKER, '')
    .replace(/\s+/g, ' ')
    .trim()
  return sanitizeUntrusted(value, limit)
}

const stopKindOf = (room, messages) => {
  // 工作室的 stopOf 要求 presentRoom 形态的 assignments；裸房间记录没有时不要读成“没停”，
  // 但也不能让一条简报把主房间带崩。缺事实就交给下面的显式字段兜底。
  try {
    return stopOf(room, messages)?.kind ?? ''
  } catch {
    return ''
  }
}

const needKindOf = (room, messages) => {
  const stopKind = stopKindOf(room, messages)
  if (stopKind !== '') return stopKind
  if (typeof room.openQuestion === 'string' && room.openQuestion.trim() !== '') return 'question'
  if (room.pendingDecision?.status === 'open') return 'decision'
  if (room.lastPlannerDecision?.kind === PLANNER_DECISION_KIND.human) return 'decision'
  if (room.blocked !== null && room.blocked !== undefined) return 'blocked'
  return ''
}

// 先人后机：等人的排前面；停住的次之；在跑的再次；其余最后。同一档新房间优先。
const rankOf = (room, needKind) => {
  if (needKind !== '') return 0
  if (room.state === ROOM_STATE.paused || room.state === ROOM_STATE.stopped) return 1
  if (room.blocked !== null && room.blocked !== undefined) return 1
  if (room.state === ROOM_STATE.active) return 2
  return 3
}

export const chiefRoomBriefs = ({ store, room = null, limit = 5 } = {}) => {
  if (store === null || store === undefined || typeof store.readRooms !== 'function') return []
  const rooms = store.readRooms() ?? []
  const briefs = rooms
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => (
      item !== null &&
      item !== undefined &&
      item.id !== room?.id &&
      item.lodge !== true &&
      // 未归档的房间在取消归档后会把 archivedAt 写回 null；只排除真正归档过的。
      !item.archivedAt &&
      item.demo !== true
    ))
    .map(({ item, index }) => {
      const messages = store.readRecentMessages?.(item.id, MAX_MESSAGES)
        ?? store.readMessages?.(item.id)
        ?? []
      const needKind = needKindOf(item, messages)
      return {
        id: item.id,
        name: clip(stripAttachmentTags(item.name ?? '房间'), MAX_NAME) || '房间',
        roomType: item.roomType ?? '',
        status: statusOf(item),
        need: needKind === '' ? '' : (needWord(needKind, 'island') ?? ''),
        needKind,
        conclusion: clip(conclusionOf(messages), MAX_CONCLUSION),
        rank: rankOf(item, needKind),
        index,
      }
    })
  return briefs
    .sort((a, b) => a.rank - b.rank || b.index - a.index)
    .slice(0, Math.max(1, Number(limit) || 5))
    .map(({ rank, index, ...brief }) => brief)
}

// 只有主房间（Lodge）需要这张表；别的聊天室仍用 linkedRoomBriefs 看子房。
export const chiefBriefsFor = ({ store, room = null, limit = 5 } = {}) => (
  room?.lodge === true ? chiefRoomBriefs({ store, room, limit }) : []
)
