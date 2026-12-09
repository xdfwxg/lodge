import { advanceProgress, NO_PROGRESS_LIMIT } from '../plan/progress.js'
import { applyRoundEvents } from '../../../rounds/command.js'

// 基座活动里的 input 是给界面看的预览，长方案会被截成「[additional data omitted]」。
// 完整的提交在回合回执里：基座记下判定工具交出的 submissionId 和这次的全量入参。
// 两份都来自基座，业务不再从活动文本里刮，也不再看工具输出长什么样。

export const createTurnState = ({ store, roomId, emit }) => {
  const turns = new Map()
  const capturedTurns = new Set()
  // 回执对账每回合只记一次。
  const receiptChecked = new Set()
  const resultRuns = new Set()

  // 重启后基座会重放历史回合；已经处理过的回合要认出来。
  // 证据/判定/停止这类“结果”落在消息上；规划师的门动作（继续、停下、退回、落方案）
  // 只落事件，所以事件里的 turnId 也算数，否则那些动作会在重放时再做一遍。
  const seed = (messages, events = []) => {
    for (const event of Array.isArray(events) ? events : []) {
      const id = event?.payload?.turnId
      if (typeof id === 'string' && id !== '') capturedTurns.add(id)
    }
    for (const message of messages) {
      const meta = message.meta ?? {}
      if ((message.kind === 'evidence' || message.kind === 'verdict' ||
        meta.kind === 'turn_stopped') &&
        typeof meta.turnId === 'string') {
        capturedTurns.add(meta.turnId)
      }
    }
  }

  const trackTool = message => {
    if (message.kind !== 'activity' || typeof message.turnId !== 'string') return
    const calls = turns.get(message.turnId) ?? []
    // 回执里带 ok：被工具拒掉的调用不能当成一次提交，判定侧要按原话让模型重交。
    const tool = { ...(message.tool ?? {}), ok: message.ok !== false }
    // 同一个工具调用会先来“开始”，完成后再补一次回执；后到的版本覆盖前一条，不能当成重复丢掉。
    const itemId = message.tool?.id ?? message.tool?.itemId
    // 没有 id 的工具事件先看回执补出来的那条：同一回合里丢了事件、消息后到，
    // 不能再多出一条重复提交。
    const index = itemId !== undefined
      ? calls.findIndex(call => (call.id ?? call.itemId) === itemId)
      : calls.findIndex(call => call.fromReceipt === true && call.name === tool.name)
    if (index >= 0) calls[index] = tool
    else calls.push(tool)
    turns.set(message.turnId, calls)
  }

  const recordTurn = progressed => {
    const current = store.readRoom(roomId)
    if (current === null) return
    // 进度字段属于房间；openQuestion 属于轮次，暂停时用事件清，不能塞进房间 payload。
    const draft = { ...current }
    const result = advanceProgress(draft, { progressed })
    const updated = store.updateRoom(roomId, room => {
      room.turnCount = draft.turnCount
      room.noProgress = draft.noProgress
      if (draft.lastProgressAt !== undefined) room.lastProgressAt = draft.lastProgressAt
      if (draft.state !== current.state) {
        room.state = draft.state
        room.idle = draft.idle
      }
      return {
        events: [
          { type: 'room.turn', payload: { turnCount: draft.turnCount, noProgress: draft.noProgress, progressed } },
          ...(result.paused ? [{ type: 'room.idle', payload: { reason: 'no-progress' } }] : []),
        ],
      }
    })
    if (updated === null) return
    if (result.paused) {
      applyRoundEvents({ store, roomId, events: [{ type: 'question.cleared', payload: {} }] })
      store.appendMessage(roomId, { kind: 'system', text: `连续 ${NO_PROGRESS_LIMIT} 轮没有产出，房间已暂停，可以接着聊。` })
    }
    emit?.('room', updated)
  }

  const markProgress = () => {
    const updated = store.updateRoom(roomId, current => {
      current.noProgress = 0
      current.lastProgressAt = Date.now()
      return { events: [{ type: 'room.progress', payload: { at: current.lastProgressAt } }] }
    })
    if (updated !== null) emit?.('room', updated)
  }

  // 回执到了就把预览换成真提交：按工具名和顺序对上这一回合的调用。
  // 一次回合里同一个工具可能交几遍（执行官常重交 submit_work）；每条回执只对一条调用，
  // 否则后几条一直是界面预览——被截断的命令会原样拿去跑。
  const applyReceipt = (turnId, receipt) => {
    const calls = turns.get(turnId) ?? []
    const submissions = Array.isArray(receipt?.submissions) ? receipt.submissions : []
    const receiptCalls = Array.isArray(receipt?.toolCalls) ? receipt.toolCalls : []
    const replaced = new Set()
    const receiptUsed = new Set()
    let added = false
    for (const submission of submissions) {
      if (typeof submission?.submissionId !== 'string') continue
      if (typeof submission.input !== 'string' || submission.input.trim() === '') continue
      const index = calls.findIndex((call, at) => (
        !replaced.has(at) && call.name === submission.tool && call.ok !== false
      ))
      if (index >= 0) {
        replaced.add(index)
        calls[index] = { ...calls[index], input: submission.input }
        const used = receiptCalls.findIndex((call, at) => (
          !receiptUsed.has(at) && call?.name === submission.tool
        ))
        if (used >= 0) receiptUsed.add(used)
        continue
      }
      // 工具事件整条丢了：回执里同一次成功调用还在，补回来；
      // 回执说它没成功（ok 不是 true）就不能当成一次交回。
      const receiptIndex = receiptCalls.findIndex((call, at) => (
        !receiptUsed.has(at) && call?.name === submission.tool && call?.ok === true
      ))
      if (receiptIndex < 0) continue
      receiptUsed.add(receiptIndex)
      calls.push({ name: submission.tool, input: submission.input, ok: true, fromReceipt: true })
      added = true
    }
    if (added || calls.length > 0) turns.set(turnId, calls)
  }

  return {
    applyReceipt,
    turns,
    receiptChecked,
    capturedTurns,
    resultRuns,
    seed,
    trackTool,
    recordTurn,
    markProgress,
  }
}
