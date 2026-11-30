import { chatStatusOf, idleDelivered, roomBusy, roomStatusOf } from '../../../shared/room-status.js'
import { PAUSE_REASON } from '../../../shared/states.js'
import { needsAction } from '../needs.js'
import { CHAT_STATE_WORD, ISLAND_WORD, ROOM_STATE_WORD, needWord } from '../room/status-words.js'

// 岛屿状态机：状态键共享，工作室和聊天室各自读自己的词表。
export const ISLAND_STATUS = Object.freeze({
  studio: Object.freeze({
    running: Object.freeze({ barLabel: null, stageLabel: ROOM_STATE_WORD.active, tone: 'active' }),
    waiting: Object.freeze({ barLabel: ISLAND_WORD.waiting, stageLabel: ISLAND_WORD.waiting, tone: 'waiting' }),
    idle: Object.freeze({ barLabel: ROOM_STATE_WORD.idle, stageLabel: ROOM_STATE_WORD.idle, tone: 'active' }),
    paused: Object.freeze({ barLabel: ROOM_STATE_WORD.paused, stageLabel: ROOM_STATE_WORD.paused, tone: 'waiting' }),
    stopped: Object.freeze({ barLabel: ROOM_STATE_WORD.stopped, stageLabel: ROOM_STATE_WORD.stopped, tone: 'stopped' }),
    archived: Object.freeze({ barLabel: ROOM_STATE_WORD.archived, stageLabel: ROOM_STATE_WORD.archived, tone: 'stopped' }),
    done: Object.freeze({ barLabel: null, stageLabel: '', tone: 'done' }),
  }),
  chat: Object.freeze({
    selecting: Object.freeze({ barLabel: CHAT_STATE_WORD.selecting, stageLabel: CHAT_STATE_WORD.selecting, tone: 'active' }),
    running: Object.freeze({ barLabel: CHAT_STATE_WORD.running, stageLabel: CHAT_STATE_WORD.running, tone: 'active' }),
    summarizing: Object.freeze({ barLabel: CHAT_STATE_WORD.summarizing, stageLabel: CHAT_STATE_WORD.summarizing, tone: 'active' }),
    waiting: Object.freeze({ barLabel: CHAT_STATE_WORD.concluded, stageLabel: CHAT_STATE_WORD.concluded, tone: 'waiting' }),
    idle: Object.freeze({ barLabel: CHAT_STATE_WORD.idle, stageLabel: CHAT_STATE_WORD.idle, tone: 'active' }),
    paused: Object.freeze({ barLabel: ISLAND_WORD.paused, stageLabel: ISLAND_WORD.paused, tone: 'waiting' }),
    // 不是房间暂停：这一轮停下了，人一开口就继续。
    interrupted: Object.freeze({ barLabel: ISLAND_WORD.interrupted, stageLabel: '', tone: 'waiting' }),
    stopped: Object.freeze({ barLabel: CHAT_STATE_WORD.stopped, stageLabel: CHAT_STATE_WORD.stopped, tone: 'stopped' }),
    archived: Object.freeze({ barLabel: CHAT_STATE_WORD.archived, stageLabel: CHAT_STATE_WORD.archived, tone: 'stopped' }),
  }),
})

export const islandWorking = room => roomBusy(room)

const studioState = room => {
  const status = roomStatusOf(room)
  const waiting = needsAction(room) !== null
  if (status === 'archived') return 'archived'
  if (status === 'stopped') return 'stopped'
  // 人自己按的暂停才是“已暂停”；审批、提问、出错这类暂停有更准的词，不该被它盖掉。
  if (status === 'paused') {
    if (room?.pauseReason !== PAUSE_REASON.user && waiting) return 'waiting'
    return 'paused'
  }
  // 只要这一轮还在跑，就不是“空闲中”；没有当前回合时让岛显示当前阶段。
  if (status === 'active') return waiting ? 'waiting' : 'running'
  if (waiting) return 'waiting'
  return idleDelivered(room) ? 'done' : 'idle'
}

const chatState = room => {
  const status = chatStatusOf(room)
  if (status === 'archived') return 'archived'
  // 房间真的暂停了才说“已暂停”；只是这一轮被停下时，说“这一轮停下了”。
  if (status === 'paused') {
    return room?.state === 'paused' ? 'paused' : 'interrupted'
  }
  if (status === 'stopped') return 'stopped'
  if (status === 'summarizing') return 'summarizing'
  if (status === 'concluded') return 'waiting'
  if (status === 'selecting') return 'selecting'
  if (status === 'running' || status === 'thinking' || status === 'discussing') return 'running'
  return 'idle'
}

// “等你决定”只留给真需要人拍板的分叉；阻塞、退回、合并冲突各有自己的词。
const waitingWordOf = need => {
  if (need === null || need === undefined) return null
  // 成员出错时服务端会说清是谁、为什么，原话优先于通用词。
  if (need.kind === 'error' && typeof need.label === 'string' && need.label !== '') return need.label
  // 其余待办的说法只有一份（shared/product-copy.js 的 NEED_WORD），行和岛只是预算不同。
  return needWord(need.kind, 'island') ?? need.label ?? null
}

export const islandStatusOf = (room, kind = 'studio') => {
  const table = ISLAND_STATUS[kind] ?? ISLAND_STATUS.studio
  const key = kind === 'chat' ? chatState(room) : studioState(room)
  const status = { key, ...table[key] }
  if (kind !== 'chat' && key === 'waiting') {
    const word = waitingWordOf(needsAction(room))
    if (word !== null) return { ...status, barLabel: word, stageLabel: word }
  }
  return status
}
