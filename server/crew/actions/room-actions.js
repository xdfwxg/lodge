import { applyRoundChange } from '../rounds/command.js'
import { fail } from '../result.js'
import { createRunActions } from './room/run.js'
import { createAdminActions } from './room/admin.js'
import { createRoundActions } from './room/round.js'
import { createPromiseActions } from '../promise/actions.js'
import { ROOM_STATE } from '../../../shared/states.js'

// 一轮工作被暂停/停止拦住；房间自身的动作和运行中动作不受这条门禁影响。
const ROUND_ACTIONS = new Set([
  // messages 不在这里：人自己按的暂停，一开口就是继续；停止/其它暂停由 messages 处理器自己拒绝。
  'rounds', 'human-choice', 'decision', 'chat-continue', 'chat-resume', 'chat-review',
  'reject-plan', 'stop-round', 'fail-round', 'supersede-round', 'resolve-merge',
  'rework', 'retry', 'rewind', 'approve-contract',
])

// 房间 HTTP 动作只按名字分派；每个动作的规则在 room/<family>.js 里。
export const createRoomActions = (ctx) => {
  const { readRoom } = ctx.store
  // 房型认领用户消息；通用动作只按 id 分派，不认识任何房型策略。
  // 工作室的处理器由组合根注入（ctx.studioMessageHandler），这里不直接 import 房型引擎。
  const messageHandlers = {
    ...(typeof ctx.chat?.handleMessage === 'function'
      ? { chat: (room, input) => ctx.chat.handleMessage(room, input) }
      : {}),
    ...(ctx.stages === undefined || typeof ctx.humanHandoffStageOf !== 'function' ||
      typeof ctx.studioMessageHandler !== 'function'
      ? {}
      : {
        studio: ctx.studioMessageHandler({
          stages: ctx.stages,
          readRoom,
          readMessages: ctx.store.readMessages,
          humanHandoffStageOf: ctx.humanHandoffStageOf,
        }),
      }),
  }
  // 轮次写入只有一条路：动作层拿到的 updateRound 也走命令层，不直接写快照。
  const deps = {
    ...ctx,
    ...ctx.store,
    updateRound: typeof ctx.updateRound === 'function'
      ? ctx.updateRound
      : (roomId, mutate, options) => applyRoundChange(ctx.store, roomId, mutate, options),
    messageHandlers,
  }
  const actions = {
    ...createRunActions(deps),
    ...createAdminActions(deps),
    ...createRoundActions(deps),
    ...createPromiseActions(deps),
  }

  const roomRequest = async (roomId, action, { method, readBody = async () => ({}) }) => {
    const room = readRoom(roomId)
    if (room === null || room.kind !== 'room') return fail('not_found', '没有这个房间')
    const handler = actions[action]
    if (handler === undefined || method !== 'POST') return fail('method', '方法不对')
    if (ROUND_ACTIONS.has(action) && (room.state === ROOM_STATE.paused || room.state === ROOM_STATE.stopped)) {
      return fail('conflict', room.state === ROOM_STATE.paused ? '房间已暂停' : '房间已停止')
    }
    return handler({ roomId, room, readBody })
  }

  return { roomRequest }
}
