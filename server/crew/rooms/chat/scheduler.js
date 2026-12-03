import { chatTransitionEvent, transitionChat } from './state.js'
import { memberDisplayName } from '../../members/labels.js'
import { memberOf } from '../../room-members.js'
import { recentAndOlder } from '../../prompt-context.js'
import { chatTurnLimitFor, turnLimitOf as chatTurnLimitOf } from '../../room-types/chat.js'
import { parseHandoffBriefFromText } from '../../../../shared/handoff-brief.js'
import { exchangesSinceRoom, hostIntentPrompt, parseHostIntent } from './host-intent.js'
import { castPrompt, fallbackCast, openingOf, parseCast } from './cast.js'
import { chatBriefOf } from './brief.js'
import { linkedRoomBriefs } from './linked.js'
import { chiefBriefsFor } from './chief.js'
import { conclusionReviewPrompt, digestText, hostPrompt, speakerPrompt, stripRoundLead, wantsStructuredSummary } from './prompts.js'
import { systemNotice } from '../../notices.js'
import { humanLabelOf } from '../../human-name.js'
import { CHAT_PHASE, ROOM_STATE } from '../../../../shared/states.js'
import { createTurnSignals } from './signals.js'

// 交互式提问（人对主持人）的等待上限；排到谁发言的等待不设时限，由监督面判活。
const DEFAULT_WAIT_MS = 120_000
const MAX_MISSES = 3

const STANCE_NEXT = Object.freeze({
  proposer: 'critic',
  critic: 'synthesizer',
  synthesizer: 'proposer',
})

export const pickChatSpeaker = ({
  speakers,
  counts,
  perMember,
  last,
  stanceOf = () => '',
  random = Math.random,
}) => {
  if (speakers.length === 0) return null
  const eligible = speakers.filter(memberId => (counts.get(memberId) ?? 0) < perMember)
  const pool = eligible.length === 0 ? speakers : eligible
  const unspoken = pool.filter(memberId => (counts.get(memberId) ?? 0) === 0)
  const candidates = unspoken.length > 0 ? unspoken : pool.filter(memberId => memberId !== last)
  const final = candidates.length > 0 ? candidates : pool
  // 先保证每人开口，再让 proposer → critic → synthesizer 互补；没有合适立场才随机。
  const preferred = STANCE_NEXT[stanceOf(last)] ?? ''
  const complementary = preferred === ''
    ? []
    : final.filter(memberId => stanceOf(memberId) === preferred)
  const choice = complementary.length > 0 ? complementary : final
  return choice[Math.min(choice.length - 1, Math.floor(random() * choice.length))] ?? null
}

// 续跑时从本轮开场后的发言补回计数，保证重启不会打破“每人先说到一次”的顺序。
const chatCountsForRound = (messages, round, speakers) => {
  const list = Array.isArray(messages) ? messages : []
  let start = -1
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const message = list[index]
    if (message?.kind === 'chat' && message?.meta?.opening === true && (message.meta.round ?? round) === round) {
      start = index
      break
    }
  }
  const counts = new Map()
  let last = null
  let lastText = ''
  for (const message of list.slice(start + 1)) {
    if (message?.kind !== 'chat' || !speakers.includes(message.authorId)) continue
    counts.set(message.authorId, (counts.get(message.authorId) ?? 0) + 1)
    last = message.authorId
    lastText = String(message.text ?? '')
  }
  return { counts, last, lastText }
}

const discussionLines = (store, roomId) => {
  const room = store.readRoom(roomId)
  const messages = store.readMessages(roomId)
    .filter(message => message.kind === 'chat' || message.kind === 'chat_rework')
  const nameOf = message => message.authorId === 'you'
    ? humanLabelOf('你')
    : message.authorId === 'system' ? '房间' : memberDisplayName(room, message.authorId)
  return recentAndOlder(messages, { nameOf })
}

export const createChatScheduler = ({
  store,
  transport,
  sendToMember,
  roomId,
  emit = () => {},
  refresh = () => {},
  random = Math.random,
  waitMs = DEFAULT_WAIT_MS,
  signals = createTurnSignals(),
  syncChat = async () => {},
}) => {
  const runs = new Map()

  const patch = mutate => {
    const updated = store.updateRoom(roomId, mutate)
    if (updated !== null) emit('room', updated)
    return updated
  }

  const hidePrompt = messageId => {
    if (typeof messageId !== 'string' || messageId === '') return
    store.updateRoom(roomId, current => {
      current.hiddenBaseMessages = [...(current.hiddenBaseMessages ?? []), messageId].slice(-80)
      return { events: [] }
    })
  }

  // 等下一次回复：先登记等待器再查历史，避免回复在两步之间到达被漏掉。
  // timeout 只给交互式提问用；排到谁发言不设时限，停下或取消由监督面和 run.cancelled 回答。
  const waitForReply = async (memberId, before, run, timeout = null) => {
    if (run.cancelled) return null
    const waiter = signals.wait({
      match: message => message.memberId === memberId && !before.has(message.messageId),
    })
    let hit = null
    try {
      hit = await transport.findReply(memberId, before)
    } catch (error) {
      // 读历史失败不是“没回应”：先把这一次登记撤掉，别让一个没人等的 promise 留在集合里。
      waiter.cancel()
      throw error
    }
    if (hit !== null) {
      waiter.cancel()
      return hit
    }
    if (timeout === null) return waiter.promise
    const timer = setTimeout(() => waiter.cancel(), timeout)
    timer.unref?.()
    try {
      return await waiter.promise
    } finally {
      clearTimeout(timer)
    }
  }

  // 主持人按话题选今晚的班底；只做一次，之后阵容固定。
  // 主持人不起回合时由监督面停下房间并取消这次运行，不在房间里等到某个时间。
  const chooseCast = async (room, run) => {
    const members = room.members ?? []
    if (members.length === 0) return null
    const before = await transport.messageIds()
    const sent = await sendToMember('host', castPrompt({ room, members }))
    hidePrompt(sent?.messageId)
    const reply = await waitForReply('host', before, run)
    return (reply === null ? null : parseCast(String(reply.text ?? ''), { members })) ?? fallbackCast(members)
  }

  const cancel = () => {
    const room = store.readRoom(roomId)
    const round = Number(room?.chat?.round) || 1
    store.cancelWork?.(`chat-run:${roomId}:${round}`)
    // 叫停也要叫醒等待器：没有回复的那一拍不会再等到任何事件。
    signals.cancelAll()
    const run = runs.get(roomId)
    if (run === undefined) return false
    run.cancelled = true
    return true
  }

  const start = async (inputRoom, { note = '', speakerIds = null, resume = false, selectCast = false } = {}) => {
    if (runs.has(roomId)) return { started: false, reason: '聊天讨论已经在进行' }
    let room = store.readRoom(roomId) ?? inputRoom
    if (transport.ready() !== true) throw new Error('房间聊天室还没准备好')
    // 选班底也属于这一轮：取消要能叫醒它，所以先登记运行。
    const run = { cancelled: false }
    runs.set(roomId, run)
    // 主持人是 Lodge 自己的隐藏成员，不占发言位置。成员和轮数都是房间固定配置。
    const hostAuthor = 'lodge'
    const allowedSpeakers = (room.members ?? []).map(member => member.id)
    let castIds = Array.isArray(room.chat?.castIds)
      ? room.chat.castIds.filter(id => allowedSpeakers.includes(id))
      : []
    // 建房后的第一轮：主持人读话题，从固定班底里请 2–6 位；之后阵容固定。
    if (selectCast === true && castIds.length === 0) {
      // 选人可能要等模型半分钟；先把“主持人在选人”写成房间事实，界面不能空等。
      patch(current => {
        current.chat = { ...current.chat, selecting: true }
        return { events: [{ type: 'chat.selecting', payload: { since: Date.now() } }] }
      })
      let picked = null
      try {
        picked = await chooseCast(room, run)
      } catch (error) {
        runs.delete(roomId)
        throw error
      } finally {
        if (picked === null) {
          patch(current => {
            if (current.chat?.selecting !== true) return { events: [] }
            current.chat = { ...current.chat, selecting: false }
            return { events: [] }
          })
        }
      }
      if (picked !== null && picked.cast.length > 0) {
        const opening = openingOf({ members: room.members, cast: picked.cast, why: picked.why })
        patch(current => {
          current.chat = {
            ...current.chat,
            castIds: picked.cast.map(item => item.id),
            castFocus: Object.fromEntries(picked.cast.map(item => [item.id, item.focus])),
            opening,
            selecting: false,
          }
          return { events: [{ type: 'chat.cast', payload: { members: picked.cast.map(item => item.id), why: picked.why } }] }
        })
        room = store.readRoom(roomId) ?? room
        castIds = picked.cast.map(item => item.id)
      }
    }
    if (run.cancelled) {
      runs.delete(roomId)
      return {
        started: true,
        cancelled: true,
        round: Number(store.readRoom(roomId)?.chat?.round) || 1,
      }
    }
    const muted = new Set(Array.isArray(room.chat?.mutedIds) ? room.chat.mutedIds : [])
    const castSet = castIds.length > 0 ? castIds : allowedSpeakers
    const requested = Array.isArray(speakerIds)
      ? [...new Set(speakerIds.filter(id => castSet.includes(id)))].slice(0, castSet.length)
      : []
    const speakers = (requested.length > 0 ? requested : castSet).filter(id => !muted.has(id))
    // 今晚请到的人全被静音：这一轮没有可讨论的人，说清楚并收掉 running，
    // 否则续聊的入口已经把房间标成“进行中”，会永远转不完。
    if (castSet.length > 0 && speakers.length === 0) {
      store.appendMessage(roomId, { kind: 'system', text: '这一轮没有人能发言；先恢复一位成员。' })
      patch(current => {
        current.chat = {
          ...current.chat,
          running: false,
          interrupted: true,
          speaker: '',
          pending: null,
        }
        return { events: [] }
      })
      return { started: false, reason: '没有可发言的成员' }
    }
    // 默认每人先说一次，再多补两次；房间存了更低的上限就按更低的来。
    const defaultLimit = chatTurnLimitFor(speakers.length)
    const leftover = chatTurnLimitOf(room)
    const turnLimit = speakers.length === 0 ? 0 : Math.min(leftover === null ? defaultLimit : leftover, defaultLimit)
    // 多出的两次要有人讲第二遍，所以每人最多两次，最终仍由 turnLimit 收口。
    const perMember = 2
    const round = Number.isInteger(room.chat?.round) && room.chat.round > 0 ? room.chat.round : 1
    const counts = new Map()
    // 重启后续跑：从已经落库的发言次数接着走，不从第一句重来。
    const resumedFrom = resume ? Math.min(turnLimit, Math.max(0, Number(room.chat?.turns) || 0)) : 0
    const seeded = resume ? chatCountsForRound(store.readMessages(roomId), round, speakers) : null
    if (seeded !== null) for (const [memberId, count] of seeded.counts) counts.set(memberId, count)
    // 上一轮的结论是这一轮共同知道的东西；刚开场还没有上一位。
    const brief = chatBriefOf(store.readMessages(roomId), { round })
    let previous = seeded !== null && typeof seeded.last === 'string' && seeded.last !== ''
      ? { name: memberDisplayName(room, seeded.last), text: seeded.lastText }
      : null
    let completed = resumedFrom
    // 发送前落盘的 pending 标记：回复已到但 turns 没来得及写时，重启用它补账。
    const markerOf = value => (
      value !== null && value !== undefined &&
      Number.isInteger(value.turn) &&
      typeof value.memberId === 'string' && value.memberId !== '' &&
      Array.isArray(value.beforeIds)
        ? value
        : null
    )
    let resumeMarker = resume ? markerOf(room.chat?.pending) : null
    if (resumeMarker !== null && (resumeMarker.turn !== resumedFrom + 1 || !speakers.includes(resumeMarker.memberId))) {
      resumeMarker = null
    }
    const runItemId = `chat-run:${roomId}:${round}`
    // 这一轮跑着的时候占住一条持久工作项；进程没了，重启后它会回到队列并续跑。
    store.enqueueWork?.({ id: runItemId, roomId, kind: 'chat.round', payload: { round }, availableAt: 0 })

    patch(current => {
      current.chat = {
        ...(current.chat ?? {}),
        round,
        phase: CHAT_PHASE.discussing,
        turnLimit,
        turns: resumedFrom,
        conclusionId: null,
        running: true,
        interrupted: false,
        speaker: '',
        // 不合法或不属于这一轮的 pending 在这里清掉，别把旧标记带进新一轮。
        pending: resumeMarker === null ? null : (current.chat?.pending ?? null),
        // 复核窗口只属于那一次复核；新一轮开口前必须清掉，否则会静音复核人。
        reviewing: null,
        note,
      }
      return { events: [{ type: resume ? 'chat.round_resumed' : 'chat.round_started', payload: { round, from: resumedFrom } }] }
    })

    try {
      if (speakers.length > 0) {
        let misses = 0
        let last = seeded?.last ?? null
        for (let turn = resumedFrom + 1; turn <= turnLimit; turn += 1) {
          const current = store.readRoom(roomId)
          if (run.cancelled || current === null || current.state !== ROOM_STATE.active) break
          room = current
          // “先别说”在轮中生效：被静音的人这一轮不再轮到，剩下的人说完就收。
          const mutedNow = new Set(Array.isArray(room.chat?.mutedIds) ? room.chat.mutedIds : [])
          const eligible = speakers.filter(id => !mutedNow.has(id))
          if (eligible.length === 0 || eligible.every(id => (counts.get(id) ?? 0) >= perMember)) break
          if (turn === 1 && !resume) {
            const opening = typeof room.chat?.opening === 'string' && room.chat.opening !== ''
              ? room.chat.opening
              : `【${room.goal}】`
            store.appendMessage(roomId, { kind: 'chat', authorId: 'lodge', text: opening, meta: { opening: true, round } })
          }
          let memberId = null
          let before = null
          let resumed = false
          if (resumeMarker !== null) {
            // 重启时这一位已经发过话：只等已有回复，不再重发。
            resumed = true
            memberId = resumeMarker.memberId
            before = new Set(resumeMarker.beforeIds)
            resumeMarker = null
          } else {
            memberId = pickChatSpeaker({
              speakers: eligible,
              counts,
              perMember,
              last,
              stanceOf: id => memberOf(room, id)?.stance ?? '',
              random,
            })
            if (memberId === null) break
            before = await transport.messageIds()
            // 先落 pending，再发；进程死在等待回复中间也能靠它补账。
            patch(state => {
              state.chat = {
                ...state.chat,
                pending: {
                  turn,
                  memberId,
                  beforeIds: [...before].slice(-1000),
                  sentAt: Date.now(),
                },
              }
              return { events: [] }
            })
            const sent = await sendToMember(memberId, speakerPrompt({
              room,
              memberId,
              round,
              turn,
              turnLimit,
              note,
              brief,
              previous,
              focus: room.chat?.castFocus?.[memberId] ?? '',
            }))
            hidePrompt(sent?.messageId)
          }
          counts.set(memberId, (counts.get(memberId) ?? 0) + 1)
          last = memberId
          patch(state => {
            state.chat = {
              ...state.chat,
              phase: CHAT_PHASE.discussing,
              // turns 只记“已经说完”的次数；正在说的这一位由 speaker 表示。
              turns: completed,
              speaker: memberId,
              running: true,
            }
            return { events: [{ type: 'chat.speaker', payload: { memberId, turn } }] }
          })
          // 重启时那一拍常常还在基座里跑：给它一次有界等待，不能只查一次历史就判“没回应”。
          // 这不是房间判活，是补账的请求上限；超时后才记一次未回应。
          const reply = resumed
            ? await waitForReply(memberId, before, run, waitMs)
            : await waitForReply(memberId, before, run)
          if (run.cancelled) break
          if (reply === null) {
            misses += 1
            patch(state => {
              state.chat = { ...state.chat, pending: null }
              return {
                events: resumed
                  ? [{ type: 'chat.turn_missed', payload: { turn, memberId, found: false } }]
                  : [],
              }
            })
            store.appendMessage(roomId, {
              kind: 'system',
              text: `${memberDisplayName(room, memberId)} 没有在限定时间内回应${misses >= MAX_MISSES ? '；本轮提前收尾' : '；继续下一位'}。`,
            })
            if (misses >= MAX_MISSES) break
            continue
          }
          misses = 0
          previous = { name: memberDisplayName(room, memberId), text: String(reply.text ?? '') }
          completed = turn
          patch(state => {
            state.chat = {
              ...state.chat,
              phase: CHAT_PHASE.discussing,
              turns: completed,
              speaker: '',
              running: true,
              pending: null,
            }
            return {
              events: resumed
                ? [{ type: 'chat.turn_recovered', payload: { turn, memberId, found: true } }]
                : [],
            }
          })
        }
      }

      if (run.cancelled) return { started: true, cancelled: true, round }
      const beforeSummary = store.readRoom(roomId)
      if (beforeSummary === null || beforeSummary.state !== ROOM_STATE.active) {
        return { started: true, cancelled: true, round }
      }
      // 结论已落库、房间状态还没写就崩溃：重启后只补状态，不再总结第二条。
      const existingConclusion = store.readMessages(roomId).find(message => (
        message.kind === 'chat_conclusion' && (message.meta?.round ?? 0) === round
      ))
      if (existingConclusion !== undefined) {
        patch(current => {
          current.chat = {
            ...current.chat,
            phase: CHAT_PHASE.concluded,
            turns: completed,
            conclusionId: existingConclusion.id,
            running: false,
            interrupted: false,
            speaker: '',
            pending: null,
          }
          return { events: [{ type: 'chat.conclusion', payload: { round, recovered: true } }] }
        })
        void refresh()
        return { started: true, round, turns: completed, recovered: true }
      }

      // 基座事件可能晚于发言轮次到达；总结前强制同步一次，迟到的发言也会落在结论之前。
      try {
        await syncChat()
      } catch {
        // 同步失败不阻塞总结；房间已有消息仍可总结。
      }
      const lines = discussionLines(store, roomId)
      const summarizing = transitionChat(store.readRoom(roomId)?.chat?.phase ?? 'discussing', 'summarize')
      if (!summarizing.ok) throw new Error(summarizing.error)
      patch(state => {
        state.chat = {
          ...state.chat,
          phase: summarizing.state,
          speaker: hostAuthor,
          running: true,
        }
        return { events: [{ type: 'chat.summary_started', payload: { round } }, chatTransitionEvent(summarizing, 'summarize', hostAuthor, '达到发言上限')] }
      })
      let before = await transport.messageIds()
      const structuredSummary = wantsStructuredSummary(note)
      let sent = await sendToMember('host', hostPrompt({
        room: store.readRoom(roomId) ?? room,
        round,
        note,
        turnLimit,
        structured: structuredSummary,
      }))
      hidePrompt(sent?.messageId)
      let reply = await waitForReply('host', before, run)
      if (reply === null && !run.cancelled) {
        before = await transport.messageIds()
        sent = await sendToMember('host', hostPrompt({
        room: store.readRoom(roomId) ?? room,
        round,
        note,
        turnLimit,
        structured: structuredSummary,
      }))
        hidePrompt(sent?.messageId)
        reply = await waitForReply('host', before, run)
      }
      if (run.cancelled) return { started: true, cancelled: true, round }

      const fallback = reply === null
      const text = !fallback
        ? stripRoundLead(reply.text ?? '')
        : digestText(lines)
      const conclusionText = text === '' ? digestText(lines) : text
      const handoffBrief = parseHandoffBriefFromText(conclusionText, store.readRoom(roomId)?.goal ?? room.goal)
      // 自然总结也按共识/分歧/未定解析；模型漏了标题时，正文仍作为共识进工作室。
      if (!structuredSummary && handoffBrief !== null && handoffBrief.consensus.length === 0) {
        const body = conclusionText.replace(/\n?下一步[：:][\s\S]*$/, '').trim()
        if (body !== '') handoffBrief.consensus = [body.slice(0, 300)]
      }
      // 主持人没在限定时间内收出结论时，平台只把讨论记录收在这里——那是“没聊完”，
      // 不是结论：不冒充 chat_conclusion，也不当下一轮的 brief 用（系统不代写结论）。
      const incomplete = fallback || text === ''
      const conclusion = store.appendMessage(roomId, {
        kind: incomplete ? 'chat_incomplete' : 'chat_conclusion',
        authorId: hostAuthor,
        text: incomplete ? `这一轮没能在限定时间内聊出结论。讨论记录：\n${digestText(lines)}` : conclusionText,
        meta: {
          round,
          turnLimit,
          turns: completed,
          host: hostAuthor,
          ...(incomplete ? {} : { fallback: false }),
          at: Date.now(),
          ...(handoffBrief === null || incomplete ? {} : { handoffBrief }),
        },
      })
      const concluded = transitionChat('summarizing', 'conclude')
      if (!concluded.ok) throw new Error(concluded.error)
      const updated = patch(current => {
        current.chat = {
          ...current.chat,
          phase: concluded.state,
          turns: completed,
          conclusionId: conclusion?.id ?? null,
          running: false,
          interrupted: false,
          speaker: '',
          pending: null,
        }
        return { events: [{ type: 'chat.conclusion', payload: { round, fallback } }, chatTransitionEvent(concluded, 'conclude', hostAuthor, '系统总结完成')] }
      })
      if (updated !== null) emit('room', store.readRoom(roomId) ?? updated)
      void refresh()
      return { started: true, round, turns: completed, fallback }
    } catch (error) {
      systemNotice({ store, roomId, text: '聊天室调度出了点问题；待处理。', error })
      return { started: true, error: String(error?.message ?? error) }
    } finally {
      runs.delete(roomId)
      store.cancelWork?.(runItemId)
      const current = store.readRoom(roomId)
      if (current?.chat?.running === true) {
        patch(state => {
          const rolled = transitionChat(state.chat.phase ?? 'discussing', 'abort')
          state.chat = {
            ...state.chat,
            running: false,
            interrupted: true,
            speaker: '',
            pending: null,
            ...(rolled.ok ? { phase: rolled.state } : {}),
          }
          return { events: rolled.ok ? [chatTransitionEvent(rolled, 'abort', 'system', '聊天调度中止')] : [] }
        })
      }
      void refresh()
    }
  }

  const hostIntent = async (inputRoom, text) => {
    if (runs.has(roomId)) return { action: 'reply', reply: '这一轮还在进行，等他们说完再继续。', speakers: [] }
    const room = store.readRoom(roomId) ?? inputRoom
    if (transport.ready() !== true) return { action: 'reply', reply: '聊天室还没准备好。', speakers: [] }
    const speakers = (room.members ?? []).map(member => member.id)
    const ask = async prompt => {
      const before = await transport.messageIds()
      let sent
      try {
        sent = await sendToMember('host', prompt)
      } catch (error) {
        // 基座说它还在跑上一轮：不按时间原地等，直接把可读的话交回人。
        if (error?.status === 409) return { busy: true }
        throw error
      }
      hidePrompt(sent?.messageId)
      // 人在等一个回答：这是交互式请求，保留一次上限，不让浏览器永久挂着。
      const reply = await waitForReply('host', before, { cancelled: false }, waitMs)
      return reply === null ? null : String(reply.text ?? reply.turn?.reply ?? '')
    }
    const allowOpen = room.lodge === true && speakers.length === 0
    // 幕僚长只在主房间出现：看的是全部房间，不是“从这里开出去的子房”。
    const chiefRooms = allowOpen ? chiefBriefsFor({ store, room }) : []
    const focusRoomIds = chiefRooms.map(item => item.id)
    const prompt = hostIntentPrompt({
      room,
      text,
      turnLimit: chatTurnLimitFor((room.chat?.castIds?.length ?? 0) || (room.members ?? []).length),
      phase: room.chat?.phase ?? '',
      linkedRooms: allowOpen ? [] : linkedRoomBriefs({ store, room }),
      chiefRooms,
      exchanges: exchangesSinceRoom(store.readMessages(roomId)),
    })
    const first = await ask(prompt)
    if (first !== null && typeof first === 'object') {
      return { action: 'reply', reply: '我这边还有一轮没说完，等我说完再问一次。', speakers: [] }
    }
    if (first === null) return { action: 'reply', reply: '我刚才没接住，再说一次？', speakers: [] }
    const parsed = parseHostIntent(first, { speakers, allowOpen, allowFocus: allowOpen, focusRoomIds })
    if (parsed.structured === true) return parsed
    // 第一次没给 JSON 就再要一次，只补格式，不重新理解。
    const repaired = await ask([
      '上一次回复不是 JSON，没法执行。',
      '只回一个 JSON，不要解释：',
      allowOpen
        ? '{"action":"reply","reply":"..."} 或 {"action":"open","room":"studio" 或 "chat","reply":"..."} 或 {"action":"focus","roomId":"...","reply":"..."}'
        : '{"action":"reply","reply":"..."} 或 {"action":"round","speakers":["成员id"],"reply":"..."}',
    ].join('\n'))
    if (repaired === null || typeof repaired === 'object') return parsed
    const second = parseHostIntent(repaired, { speakers, allowOpen, allowFocus: allowOpen, focusRoomIds })
    if (second.structured !== true) return parsed
    return second
  }

  // 结论交给工作室前的一次窄复核：只读本轮记录，不占发言顺序，不改轮次。
  const reviewConclusion = async ({ room: inputRoom, reviewerId, conclusion }) => {
    const room = store.readRoom(roomId) ?? inputRoom
    if (transport.ready() !== true) throw new Error('房间聊天室还没准备好')
    const reviewer = memberOf(room, reviewerId)
    if (reviewer === null) throw new Error('复核人不在这个房间')
    // 复核是内部检查，不是发言：窗口内这位成员的回复不投影进时间线。
    const setReviewing = value => patch(current => {
      current.chat = { ...(current.chat ?? {}), reviewing: value }
      return { events: [] }
    })
    setReviewing(reviewerId)
    let captured = false
    try {
      const before = await transport.messageIds()
      const sent = await sendToMember(reviewerId, conclusionReviewPrompt({
        room,
        reviewer,
        conclusion,
        transcript: discussionLines(store, roomId),
      }))
      hidePrompt(sent?.messageId)
      const reply = await waitForReply(reviewerId, before, { cancelled: false }, waitMs)
      if (reply === null) throw new Error('结论复核没有在限定时间内回答')
      // 回复可能已经晚于事件进房间；先同步一次让窗口吞掉它，再记回合 id 兜住迟到的事件。
      try {
        await syncChat()
      } catch {
        // 同步失败不影响复核结果；回合 id 仍会挡住下一次投影。
      }
      const turnId = typeof reply.turnId === 'string' ? reply.turnId : ''
      if (turnId !== '') {
        patch(current => {
          current.chat = {
            ...(current.chat ?? {}),
            reviewing: null,
            hiddenTurns: [...(current.chat?.hiddenTurns ?? []), turnId].slice(-20),
          }
          return { events: [] }
        })
        captured = true
      }
      return { text: String(reply.text ?? '').trim() }
    } finally {
      // 复核失败或回复没有回合身份时，窗口必须在这次调用结束前关掉；不能留到下一轮。
      if (!captured) {
        patch(current => {
          if (current.chat?.reviewing !== reviewerId) return null
          current.chat = { ...current.chat, reviewing: null }
          return { events: [] }
        })
      }
    }
  }

  return { start, hostIntent, reviewConclusion, cancel, isRunning: () => runs.has(roomId) }
}
