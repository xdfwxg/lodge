import { Fragment, createElement as h } from 'react'
import { GoalIslandHeader } from '../../goal-island/adapter.js'
import { chatIslandGoal } from './island.js'
import { ReceiptIntake } from './receipt-intake.js'
import { Timeline } from './timeline.js'
import { hostLabelOf } from '../host.js'
import { StatePanel } from '../../state-panel.js'
import { PausedPanel } from '../paused-panel.js'
import { TypingLine } from '../typing-line.js'
import { chatStartedOf, chatStatusOf } from '../../../../shared/room-status.js'


// 聊天室的房间视图：只认自己的决策、时间线与输入中状态，不碰工作室。
export const chatView = {
  id: 'chat',
  className: 'crew-room-chat',
  header: ({ room, actions, state }) => {
    const island = h(GoalIslandHeader, {
      room,
      goal: chatIslandGoal(room),
      status: state?.phase === 'reconnecting'
        ? h('div', { className: 'crew-connection-status', role: 'status' }, '连接中断，正在重连…')
        : null,
      onOpenRoom: actions.selectRoom,
      onSignalAction: signal => {
        if (signal?.needs !== 'connection' && signal?.needs !== 'mcp' && signal?.needs !== 'supervisor') return false
        if (typeof actions.resume === 'function') actions.resume()
        return true
      },
    })
    if (room.state !== 'paused') return island
    return h(Fragment, null, island, h(PausedPanel, {
      room,
      onResume: () => actions.resume(),
      onFixMember: memberId => actions.swapBody(memberId),
    }))
  },
  activity: () => null,
  transcript: ({ room, members, actions }) => {
    const hasConversation = (room.messages ?? []).some(message => (
      message.kind === 'chat' || message.kind === 'chat_conclusion'
    ))
    const selecting = room.state === 'active' && room.chat?.selecting === true
    const intro = selecting
      ? h(StatePanel, {
        key: `selecting-${room.id}`,
        title: '正在请人',
        body: '主持人正在按话题请几位成员，马上开始。',
      })
      : hasConversation || chatStartedOf(room) || room.state !== 'active'
        ? null
        : h(StatePanel, {
          key: `intro-${room.id}`,
          title: '随便聊聊',
          body: '想聊就聊，聊到有结论再决定下一步。',
        })
    return h(Fragment, null,
      intro,
      // 停下的讨论不另开一个“继续”面板：在输入框说一句“继续”就接着这一轮。
      h(ReceiptIntake, { key: `receipt-${room.id}`, receipt: room.receipt }),
    h(Timeline, {
      key: `timeline-${room.id}`,
      room,
      members,
      hideKinds: [],
      onApproval: actions.approval,
      onAnswerCard: actions.answerCard,
      onCancelQueue: actions.cancelQueue,
      onSteerQueue: actions.steerQueue,
      onStartStudio: actions.reviewAndStartStudio ?? actions.startStudio,
      onExecute: actions.execute,
      onOpenRoom: actions.selectRoom,
      onNotice: actions.notice,
    }))
  },
  presence: () => null,
  composerPlaceholder: ({ room }) => room.demo === true && room.live !== true
    ? '示例房间不接模型 · 已停在结论'
    : `对 ${hostLabelOf(room) || 'Lodge 主持'} 说…`,
  // 谁在发言由身体状态行说；这里只补主持人的“正在看”和“正在总结”。
  typing: ({ room, locked }) => {
    const status = chatStatusOf(room)
    if (status === 'thinking') {
      return h(TypingLine, { label: `${hostLabelOf(room)} 正在看` })
    }
    return !locked && status === 'summarizing'
      ? h(TypingLine, { label: `${hostLabelOf(room)} 正在总结` })
      : null
  },
}
