import { fail, ok } from '../../result.js'
import { usageBudgetExceeded } from '../../../../shared/usage.js'
import { BUDGET_SPENT, pauseForBudget } from '../../rounds/budget.js'
import { plainRuntimeError } from '../../base-error.js'
import { chatTransitionEvent, transitionChat } from './state.js'
import { systemNotice } from '../../notices.js'
import { CHAT_PHASE, ROOM_STATE } from '../../../../shared/states.js'
import { chatModeOf } from '../../../../shared/room-status.js'
import { MENTION_ALL } from '../../../../shared/mentions.js'
import { explicitRoundRequest } from './host-intent.js'

// 结论复核选人：先避开最后一位发言人，再优先质疑立场，最后优先换一家厂商。
const conclusionReviewerOf = (room, messages) => {
  const members = Array.isArray(room?.members) ? room.members : []
  if (members.length === 0) return null
  const lastSpeaker = [...(Array.isArray(messages) ? messages : [])].reverse()
    .find(message => (
      message?.kind === 'chat' &&
      message?.authorId !== 'you' &&
      message?.authorId !== 'lodge' &&
      members.some(member => member.id === message.authorId)
    ))?.authorId
  const pool = members.filter(member => member.id !== lastSpeaker)
  const candidates = pool.length > 0 ? pool : members
  const critics = candidates.filter(member => member.stance === 'critic')
  const preferred = critics.length > 0 ? critics : candidates
  const lastEngine = members.find(member => member.id === lastSpeaker)?.body?.engine
  return preferred.find(member => member.body?.engine && member.body.engine !== lastEngine) ?? preferred[0] ?? null
}

// 聊天室只有 room.chat；结论之后继续聊，不经过工作室的 stages/gates，也不需要确认。

export const createServiceChat = ({ store, live, emit }) => {
  const { appendMessage, readMessages, updateRoom } = store
  // 归档会留下 stopped；恢复后是 idle。聊天室由人主动继续/恢复时不要求 active，
  // 否则恢复后的房间会永远锁在“已经停了”，那一轮再也接不上。
  const canRunChat = room => room.state === ROOM_STATE.active || room.state === ROOM_STATE.idle

  const continueChat = (room, body = {}, { recordNote = true } = {}) => {
    if (room.roomType !== 'chat') return fail('invalid', '不是聊天室')
    if (!canRunChat(room)) return fail('conflict', '房间已经停了')
    if (room.live !== true || typeof live.continueChat !== 'function' || live.isAttached?.(room.id) !== true) {
      return fail('conflict', '聊天室还没有连上 Agent')
    }
    if (usageBudgetExceeded(room)) {
      pauseForBudget({ store, emit, roomId: room.id })
      return fail('conflict', BUDGET_SPENT)
    }
    const chat = room.chat
    if (chat === undefined || chat.running === true || chat.phase !== CHAT_PHASE.concluded) {
      return fail('conflict', '现在还没有结论可以接着聊')
    }
    const event = 'continue_discuss'
    const moved = transitionChat(chat.phase, event)
    if (!moved.ok) return fail('conflict', moved.error)
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 2000) : ''
    // 用户消息已经由调用方落库时不再写第二条；chat-rework 只用于“再讨论一轮”这个动作。
    const message = recordNote
      ? appendMessage(room.id, {
        kind: 'chat_rework',
        authorId: 'you',
        text: note === '' ? '再讨论一轮。' : note,
        meta: { round: chat.round ?? 1, phase: chat.phase },
      })
      : null
    const updated = updateRoom(room.id, current => {
      current.chat = {
        ...current.chat,
        round: (current.chat.round ?? 1) + 1,
        phase: moved.state,
        turns: 0,
        conclusionId: null,
        running: true,
        interrupted: false,
        speaker: '',
        note,
      }
      return { events: [{ type: 'chat.continued', payload: { round: current.chat.round } }, chatTransitionEvent(moved, event, 'you', note === '' ? '继续讨论' : note)] }
    })
    if (updated === null) return fail('not_found', '没有这个房间')
    emit('room', updated)
    void live.continueChat(updated, note, { speakerIds: body.speakerIds }).catch(error => {
      systemNotice({ store, roomId: room.id, text: '没能继续讨论；稍后再试。', error })
      const reset = updateRoom(room.id, current => {
        if (current.chat?.running !== true) return null
        const rolled = transitionChat(current.chat.phase ?? 'discussing', 'abort')
        current.chat = { ...current.chat, running: false, speaker: '', ...(rolled.ok ? { phase: rolled.state } : {}) }
        return { events: rolled.ok ? [chatTransitionEvent(rolled, 'abort', 'system', '这次没能继续讨论，再试一次')] : [] }
      })
      if (reset !== null) emit('room', reset)
    })
    return ok({ room: updated, message })
  }

  const restart = (room, body = {}) => {
    if (room.roomType !== 'chat') return fail('invalid', '不是聊天室')
    if (!canRunChat(room)) return fail('conflict', '房间已经停了')
    if (room.live !== true || typeof live.continueChat !== 'function' || live.isAttached?.(room.id) !== true) {
      return fail('conflict', '聊天室还没有连上 Agent')
    }
    if (usageBudgetExceeded(room)) {
      pauseForBudget({ store, emit, roomId: room.id })
      return fail('conflict', BUDGET_SPENT)
    }
    const chat = room.chat
    if (chat === undefined || chat.running === true) return fail('conflict', '聊天讨论已经在进行')
    if (chat.phase !== CHAT_PHASE.discussing) return fail('conflict', '现在没有可恢复的讨论')
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 2000) : ''
    const updated = updateRoom(room.id, current => {
      if (current.chat?.running === true) return null
      current.chat = {
        ...current.chat,
        running: true,
        interrupted: false,
        // 从已经说完的次数续跑，不把这一轮从第一句重来。
        turns: current.chat.turns ?? 0,
        speaker: '',
        note,
      }
      return { events: [{ type: 'chat.resumed', payload: { round: current.chat.round ?? 1 } }] }
    })
    if (updated === null) return fail('conflict', '聊天状态已变化，重试')
    emit('room', updated)
    appendMessage(room.id, { kind: 'system', text: '接着这一轮继续，已经说过的话都还在。' })
    void live.continueChat(updated, note, { resume: true }).catch(error => {
      systemNotice({ store, roomId: room.id, text: '没能恢复讨论；稍后再试。', error })
      const reset = updateRoom(room.id, current => {
        if (current.chat?.running !== true) return null
        current.chat = { ...current.chat, running: false, speaker: '' }
        return { events: [] }
      })
      if (reset !== null) emit('room', reset)
    })
    return ok({ room: updated })
  }

  const setHostThinking = (room, value) => {
    const updated = updateRoom(room.id, current => {
      if (current.chat === undefined) return null
      current.chat = { ...current.chat, hostThinking: value }
      return { events: [] }
    })
    if (updated !== null) emit('room', updated)
  }

  const input = async (room, body = {}) => {
    if (room.roomType !== 'chat') return fail('invalid', '不是聊天室')
    if (room.live !== true || typeof live.hostIntent !== 'function' || live.isAttached?.(room.id) !== true) {
      return fail('conflict', '聊天室还没有连上 Agent')
    }
    const text = typeof body.note === 'string' ? body.note.trim().slice(0, 8000) : ''
    if (text === '') return fail('invalid', '消息不能为空')
    let intent
    setHostThinking(room, true)
    try {
      intent = await live.hostIntent(room, text)
    } catch (error) {
      // 内部状态码和接口路径只进日志；界面上只说人话。
      return fail('conflict', plainRuntimeError(error))
    } finally {
      setHostThinking(room, false)
    }
    // Lodge 判断要开房：把判断交回给房间动作，由它建工作室或聊天室并留记录。
    if (intent.action === 'open') return ok({ room, intent })
    // 幕僚长指路：只写一条带 openRoomId 的消息，目标房间一点也不改。
    if (intent.action === 'focus') {
      const target = store.readRoom?.(intent.roomId) ?? null
      // 取消归档的房间把 archivedAt 写回 null，只有真正归档过的才拦。
      if (target === null || (target.archivedAt ?? null) !== null) {
        const message = appendMessage(room.id, {
          kind: 'chat',
          authorId: 'lodge',
          text: intent.reply || '那间房已经不在了。',
        })
        return ok({ room, message })
      }
      const message = appendMessage(room.id, {
        kind: 'chat',
        authorId: 'lodge',
        text: intent.reply || `去看看：${target.name ?? '这间房'}`,
        meta: { openRoomId: target.id, openRoomName: target.name, chiefAction: 'focus' },
      })
      return ok({ room, message })
    }
    if (intent.action === 'round' && explicitRoundRequest(text)) {
      const result = continueChat(room, { note: text, speakerIds: intent.speakers }, { recordNote: false })
      if (result.ok !== true) return result
      if (intent.reply !== '') appendMessage(room.id, { kind: 'chat', authorId: 'lodge', text: intent.reply })
      return result
    }
    // 主持想开轮、但这句不是明确要求：按回答处理，房间不被一句话重新开动。
    if (intent.action === 'round') {
      const message = appendMessage(room.id, {
        kind: 'chat',
        authorId: 'lodge',
        text: intent.reply === '' ? '想叫大家聊一轮的话，直接说“叫大家都说说”。' : intent.reply,
      })
      return ok({ room, message })
    }
    const message = appendMessage(room.id, { kind: 'chat', authorId: 'lodge', text: intent.reply })
    return ok({ room, message })
  }

  // 用户消息先由聊天室自己认领：叫所有人、点名、还是交给主持。
  // 通用房间动作只负责把 live 房间的消息送到这里，不再认识聊天策略。
  const handleMessage = async (room, { text = '', mentions = [] } = {}) => {
    const value = String(text ?? '').trim().slice(0, 8000)
    // 停下的讨论，人一句“继续”就是接着这一轮；不必先点一次面板。
    if (
      /^(继续|接着聊|continue)[。.!！]?$/i.test(value) &&
      room.chat?.interrupted === true &&
      room.chat?.running !== true
    ) {
      return restart(room, { note: '' })
    }
    // 用户的话先落进房间；主持的回复、开轮和点名都只是它之后的动作。
    if (value !== '') appendMessage(room.id, { kind: 'chat', authorId: 'you', text: value })
    const mode = chatModeOf(room)
    if (mentions.includes(MENTION_ALL)) {
      return mode === 'open'
        ? continueChat(room, { note: value, speakerIds: (room.members ?? []).map(member => member.id) }, { recordNote: false })
        : fail('conflict', '这一轮还在讨论，等结论出来再叫所有人。')
    }
    // 点名只叫今晚请到、且没被静音的人；静音是“先别说”，点名也不能绕过去。
    const castIds = Array.isArray(room.chat?.castIds) && room.chat.castIds.length > 0 ? room.chat.castIds : null
    const muted = new Set(Array.isArray(room.chat?.mutedIds) ? room.chat.mutedIds : [])
    const named = mentions.filter(id => (
      (room.members ?? []).some(member => member.id === id) &&
      (castIds === null || castIds.includes(id)) &&
      !muted.has(id)
    ))
    if (named.length > 0) {
      if (mode === 'round') return fail('conflict', '这一轮还在讨论，等结束再点名；着急就先叫停。')
      const names = named
        .map(id => (room.members ?? []).find(member => member.id === id)?.name)
        .filter(name => typeof name === 'string' && name !== '')
      await live.send(room.id, value, {
        mentions: named,
        ...(names.length === 0 ? {} : { meta: { direct: names } }),
      })
      return ok({ accepted: true })
    }
    return input(room, { note: value })
  }

  // 只复核一条已经落库的结论；不新建轮次，也不改发言顺序。
  const reviewConclusion = async (room, body = {}) => {
    if (room.roomType !== 'chat') return fail('invalid', '不是聊天室')
    if (!canRunChat(room)) return fail('conflict', '房间已经停了')
    if (room.live !== true || typeof live.reviewChatConclusion !== 'function' || live.isAttached?.(room.id) !== true) {
      return fail('conflict', '聊天室还没有连上 Agent')
    }
    const messages = readMessages(room.id)
    const conclusion = typeof body.conclusionId === 'string' && body.conclusionId !== ''
      ? messages.find(message => message.id === body.conclusionId && message.kind === 'chat_conclusion')
      : [...messages].reverse().find(message => message.kind === 'chat_conclusion')
    if (conclusion === undefined || conclusion === null) return fail('invalid', '没有找到这条结论')
    const reviewer = conclusionReviewerOf(room, messages)
    if (reviewer === null) {
      // 没有别人可复核：说清这是“没人复核”，不是“复核通过”。
      appendMessage(room.id, {
        kind: 'system',
        text: '房间里没有其他成员可以复核这条结论；按讨论记录转交。',
        meta: { kind: 'conclusion_review', pass: null, skipped: true, conclusionId: conclusion.id },
      })
      return ok({ pass: true, skipped: true, room })
    }
    let result
    try {
      result = await live.reviewChatConclusion(room, {
        reviewerId: reviewer.id,
        conclusion: conclusion.text,
      })
    } catch (error) {
      return fail('conflict', `结论复核没能开始：${String(error?.message ?? error)}`)
    }
    const lines = String(result?.text ?? '').trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    const first = lines[0] ?? ''
    const pass = /^(PASS|通过|没有问题|无问题)/i.test(first)
    const detail = lines.slice(1).join(' ').slice(0, 300)
    const text = pass
      ? `${reviewer.name} 复核了结论：没有超出讨论记录。`
      : `${reviewer.name} 复核了结论，指出可能有依据缺口${detail === '' ? '。' : `：${detail}`}`
    const message = appendMessage(room.id, {
      kind: 'system',
      authorId: reviewer.id,
      text,
      meta: {
        kind: 'conclusion_review',
        pass,
        reviewerId: reviewer.id,
        conclusionId: conclusion.id,
      },
    })
    return ok({
      room,
      pass,
      detail,
      reviewer: { id: reviewer.id, name: reviewer.name },
      message,
    })
  }

  return { continue: continueChat, handleMessage, input, restart, reviewConclusion }
}
