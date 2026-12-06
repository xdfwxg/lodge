// 作者引用 → 成员 id 只有一份定义；这里只是内核侧的旧名字。
import { memberIdOfRef as memberForRef } from '../../room-members.js'
export { memberForRef }

import { memberDisplayName, toDisplayText } from '../../members/labels.js'
import { actionForTool } from '../../../../shared/tool-action.js'
import { isInternalPrompt } from '../../internal-prompts.js'
import { roomPresentationOfRoom } from '../../rooms/kinds.js'
import { attemptScopeOf } from '../../../../shared/attempt.js'
import { denialTextOf } from '../../../../shared/denial-copy.js'
import { limitCopyOf } from '../../../../shared/limit-copy.js'

export const memberNameOf = memberDisplayName

// 基座忙碌时发出的消息会排队，落库 id 和发送响应 id 不同；用回显文本和落库时间配对，避免同一条人的话出现两次。
const ECHO_WINDOW_MS = 120_000

export const matchEcho = (messages, text, at) => {
  if (!Array.isArray(messages)) return undefined
  const candidates = messages.filter(message => (
    message?.authorId === 'you' &&
    message?.meta?.echo === true &&
    message?.meta?.baseId === undefined &&
    message?.text === text
  ))
  if (candidates.length === 0) return undefined
  if (typeof at !== 'number') return candidates[candidates.length - 1]
  const near = candidates.filter(message => (
    typeof message.ts === 'number' && Math.abs(message.ts - at) < ECHO_WINDOW_MS
  ))
  return near.sort((a, b) => Math.abs(a.ts - at) - Math.abs(b.ts - at))[0]
}

export const createMessageProjector = ({ store }) => {
  // 一次工具调用的两帧（开始 / 回执）落到同一条时间线记录上。
  // 只记 id，不每次读全量消息；超过上限先清空，宁可多一行也不让映射无限长。
  // 每个房间一个桶：一个房间的映射满了只能清它自己的，不能把别的房间正在配对的开始/回执冲掉。
  const toolRowsByRoom = new Map()
  const toolRowKey = (roomId, turnId, itemId) => `${roomId}:${turnId}:${itemId}`
  const rememberToolRow = (roomId, key, id) => {
    let rows = toolRowsByRoom.get(roomId)
    if (rows === undefined) {
      rows = new Map()
      toolRowsByRoom.set(roomId, rows)
    }
    if (rows.size > 2000) rows.clear()
    rows.set(key, id)
  }
  // 作者引用只认得成员身体上的 ref；成员线程里的消息由调用方把这一位成员一起交进来。
  // 认不出是谁的消息不能编一个角色名当作者（旧代码写死 'executor'，界面只会显示一个“—”）。
  const toStored = (roomId, message, fallbackMemberId = null) => {
    const room = store.readRoom(roomId)
    if (room?.hiddenBaseMessages?.includes(message.id) === true) return null
    // 房型决定哪些基座消息不是发言（例如聊天室的结论复核回复）。
    if (roomPresentationOfRoom(room)?.hiddenMessageOf?.(room, message) === true) return null
    // 多人聊天室里，主持人只通过系统落库的开场和结论说话；基座里它的原话（包括选班底的 JSON）不进时间线。
    const hostRef = roomPresentationOfRoom(room)?.hostOf?.(room)?.memberRef
    if (
      typeof hostRef === 'string' && hostRef !== '' &&
      message.authorRef === hostRef && (room?.members ?? []).length > 0
    ) return null
    if (isInternalPrompt(message.text)) return null
    const memberId = memberForRef(room, message.authorRef)
      ?? (typeof fallbackMemberId === 'string' && fallbackMemberId !== '' ? fallbackMemberId : null)
    const common = { id: message.id, roomId, ts: message.at }
    // 保险丝断掉的消息：基座给的 text 是空的，句子由产品从事实渲染。
    const limitText = message.limit === undefined ? '' : limitCopyOf(message.limit)
    const text = limitText !== '' ? limitText : toDisplayText(room, message.text)
    // 基座会在一条回答后再补一条空 text；它不是一句话，不该变成空气泡。
    if (String(text ?? '').trim() === '') return null
    if (message.role === 'user') return { ...common, kind: 'chat', authorId: 'you', text }
    // 聊天室只展示真正的发言；基座的 recent-work brief 之类运行提示不是聊天内容。
    if (message.kind === 'activity' && roomPresentationOfRoom(room)?.hideActivity === true) return null
    if (message.kind === 'activity') {
      const rawTool = typeof message.tool?.name === 'string' ? message.tool.name.trim() : ''
      // 基座偶尔把「XX 的 recent-work brief」这类说明塞进 tool.name；只保留工具标识。
      const tool = /^[\w.:/-]+$/.test(rawTool) ? rawTool : ''
      // 动作分类是业务事实，界面和审批都不再各自按名字猜。
      const action = actionForTool(rawTool)
      // 工具在做什么（命令、文件）只留短摘要，让界面能说“在干啥”；完整输出仍走证据。
      const step = message.tool?.step ?? {}
      const hint = value => (typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, 200) : '')
      const target = hint(step.target)
      const detail = hint(step.detail)
      // 同一次工具调用先来开始、再来回执：时间线只留一行，后到的结果覆盖前一条，
      // 不把一次 bash 记成两条“bash”。按 itemId + turnId 认同一次调用。
      // 引擎把基座的 itemId 归一成 tool.id；两种都认，开始和回执才能收成一行。
      const itemId = typeof message.tool?.itemId === 'string' && message.tool.itemId !== ''
        ? message.tool.itemId
        : (typeof message.tool?.id === 'string' ? message.tool.id : '')
      const turnId = typeof message.turnId === 'string' ? message.turnId : ''
      const key = itemId === '' || turnId === '' ? '' : toolRowKey(roomId, turnId, itemId)
      const previous = key === '' ? undefined : toolRowsByRoom.get(roomId)?.get(key)
      const id = previous ?? message.id
      if (key !== '') rememberToolRow(roomId, key, id)
      if (memberId === null) return null
      return {
        ...common,
        id,
        kind: 'activity',
        authorId: memberId,
        text,
        meta: {
          // 还没结束的调用没有 ok：界面据此知道它还在跑。
          ...(typeof message.ok === 'boolean' ? { ok: message.ok } : {}),
          ...(tool === '' ? {} : { tool }),
          ...(action === null ? {} : { action }),
          ...(target === '' ? {} : { target }),
          ...(detail === '' ? {} : { detail }),
          ...(itemId === '' ? {} : { itemId }),
          ...(turnId === '' ? {} : { turnId }),
        },
      }
    }
    if (message.kind === 'question') {
      if (message.card?.requestId === undefined) {
        return { ...common, kind: 'system', text: `待处理：${text}` }
      }
      // 卡片只属于产生它的阶段和重做轮次；阶段推进或重做后自然失效。
      const scope = attemptScopeOf({
        room,
        messages: store.readMessages?.(roomId) ?? [],
        memberId,
      })
      if (memberId === null) return null
      return {
        ...common,
        kind: 'question',
        authorId: memberId,
        text,
        meta: { card: { ...message.card, scope } },
      }
    }
    // digest 是基座的上下文摘要，不是成员说的话；notice 等是运行提示，归系统，不伪装成聊天。
    if (message.kind === 'digest') return null
    if (['notice', 'lookup', 'resumed', 'cut', 'stopped', 'done'].includes(message.kind)) {
      if (text === '') return null
      // 边界拒绝是事实：留下发生了什么和回合身份，交付回执按回合归属，不靠文字猜。
      if (message.meta?.kind === 'denial') {
        // 基座报事实，房间说人话：措辞只在 shared/denial-copy.js 一处。
        const text = denialTextOf({ operation: message.meta.operation, target: message.meta.target })
        store.appendEvent?.(roomId, 'boundary.denied', {
          messageId: message.id,
          operation: typeof message.meta.operation === 'string' ? message.meta.operation : '',
          target: typeof message.meta.target === 'string' ? message.meta.target : '',
          turnId: typeof message.turnId === 'string' ? message.turnId : null,
          memberId: memberId ?? null,
          text,
        })
        return {
          ...common,
          kind: 'system',
          text,
          ...(typeof message.turnId === 'string' && message.turnId !== '' ? { turnId: message.turnId } : {}),
          meta: {
            kind: 'denial',
            ...(typeof message.meta.operation === 'string' ? { operation: message.meta.operation } : {}),
            ...(typeof message.meta.target === 'string' ? { target: message.meta.target } : {}),
          },
        }
      }
      return { ...common, kind: 'system', text }
    }
    // 回合身份留在消息上：同一个成员的一次回答若被拆成几条，房间只留最后一条。
    const turnMeta = typeof message.turnId === 'string' && message.turnId !== ''
      ? {
        turnId: message.turnId,
        ...(typeof message.turnFinal === 'boolean' ? { turnFinal: message.turnFinal } : {}),
      }
      : null
    if (memberId === null) return null
    return {
      ...common,
      kind: 'chat',
      authorId: memberId,
      text,
      ...(turnMeta === null ? {} : { meta: turnMeta }),
    }
  }

  return { toStored }
}
