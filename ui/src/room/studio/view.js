import { Fragment, createElement as h } from 'react'
import { GoalIslandHeader } from '../../goal-island/adapter.js'
import { idleDelivered, roomStatusOf, roundStatusOf } from '../../../../shared/room-status.js'
import { ROUND_STATUS } from '../../../../shared/states.js'
import { PausedPanel } from '../paused-panel.js'
import { StudioTranscript } from './transcript.js'
import { ContractButton } from './contract-view.js'
import { petLineOf } from '../../goal-island/pet-line.js'
import { StudioCommandPalette } from './command-palette.js'
import { StudioContextDock } from './context-dock.js'
import { returnToChatSeed } from '../../room-seeds.js'
import { TypingLine } from '../typing-line.js'
import { PromiseCard } from '../promise-card.js'
import { LastSeenLine } from '../last-seen.js'
import { DEFAULT_PROMISE_SCHEDULE } from '../../../../shared/promise.js'
import { stripAttachmentTags } from '../../../../shared/attachments.js'
import { studioTyping } from './typing.js'
import { StudioBriefLine } from './brief-line.js'

// 拍板只有一个入口：把视线和焦点带到那张卡上，动作留在卡上。
const focusDecisionCard = () => {
  const card = typeof document === 'undefined' ? null : document.querySelector('[data-room-decision]')
  if (card === null) return false
  card.scrollIntoView({ block: 'center', behavior: 'smooth' })
  card.querySelector('button:not([disabled]), textarea, input')?.focus?.({ preventScroll: true })
  return true
}

// 工作室的房间视图：一条聊天记录、一行状态、一个输入框；动作只在轮到你时出现。
export const studioView = {
  id: 'studio',
  className: 'crew-room-studio',
  header: ({ room, actions, state }) => {
    // 重派人扣下去以后要能看到结果：被拒绝时把原因放回房间，不让按钮变成没反应。
    const retryStage = async stage => {
      const result = await actions.retry(stage, '')
      if (result?.ok === false) actions.notice?.(result?.error ?? '这一步没能重新派出去')
    }
    const nav = [
      room.sourceRoomId && room.sourceName
        ? h('button', {
          key: 'source',
          type: 'button',
          className: 'crew-link',
          onClick: () => actions.selectRoom(room.sourceRoomId),
        }, `← ${room.sourceName}`)
        : null,
    ].filter(Boolean)
    const shortcut = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform) ? '⌘K' : 'Ctrl K'
    const openActions = () => {
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('lodge:open-actions'))
    }
    // 灵宠只说白名单里的环境状态；需要人处理的事留给卡片。
    const say = petLineOf(room, state)
    return h(Fragment, null,
      h('div', { className: 'studio-topbar' },
        h('div', { className: 'studio-topbar-nav' },
          nav.flatMap((node, index) => (index === 0
            ? [node]
            : [h('span', { key: `dot-${index}`, className: 'studio-topbar-dot', 'aria-hidden': 'true' }, '·'), node]))),
        h('div', { className: 'studio-topbar-actions' },
          h(ContractButton, { contract: room.contract, stages: room.stages }),
          h('button', {
            type: 'button',
            className: 'studio-actions-open',
            title: `打开动作面板（${shortcut}）`,
            'aria-keyshortcuts': 'Meta+K Control+K',
            onClick: openActions,
          }, '动作', h('kbd', { className: 'studio-actions-key', 'aria-hidden': 'true' }, shortcut)))),
      h(GoalIslandHeader, {
        room,
        say,
        onSignalAction: (signal, action) => {
          // 拍板只有一个地方：岛上的“去处理”把人带到那张卡，动作留在卡上。
          // 只认真正的拍板信号（needs）；kind 是所有决策类信号的家族名，
          // 拿它判断会把复核超时、卡住这些也一起吞掉，按钮就“点了没反应”。
          if (signal?.needs === 'decision') return focusDecisionCard()
          // 连不上模型服务时，按钮就是“重试”：立刻再连一次，不等下一轮自动重连。
          if (signal?.needs === 'connection' && typeof actions.resume === 'function') {
            actions.resume()
            return true
          }
          if (signal?.needs === 'supervisor' && typeof actions.resume === 'function') {
            actions.resume()
            return true
          }
          if (['blocked', 'parallel', 'stalled'].includes(signal?.needs) && Number.isInteger(signal.stage)) {
            // 交付型的一步能真的重跑；还没开工的一步（等方案）只能把话带到规划师那儿。
            if (signal.stageKind === 'deliverable' || signal.needs === 'parallel') void retryStage(signal.stage)
            else void actions.send('继续')
            return true
          }
          // 合并冲突有自己的卡片：交回去，让「去处理」滚到那张卡上。
          if (signal?.needs === 'merge') return false
          if (signal?.needs !== 'review-timeout' || !Number.isInteger(signal.stage)) return false
          // 交给我看看：不碰房间，把人带到房间里要处理的位置。
          if (action === 'mine') return false
          if (action === 'rework') actions.rework(signal.stage, '')
          else actions.verify(signal.stage)
          return true
        },
      }),
      // 岛上讲目标与步骤；这一行只补谁在做、在等谁、验到哪、谁验的。
      h(StudioBriefLine, { key: `brief-${room.id}`, room, onDecision: focusDecisionCard }),
      h(LastSeenLine, { key: `seen-${room.goalState?.id ?? room.id}`, room }),
      h(PausedPanel, {
        room,
        onResume: () => actions.resume(),
        onFixMember: memberId => actions.swapBody(memberId),
      }),
      h(PromiseCard, {
        room,
        onRun: () => actions.runPromise(),
        onResume: () => actions.updatePromise({ status: 'active' }),
        onStop: () => actions.updatePromise({ status: 'stopped' }),
        onUpdate: input => actions.updatePromise(input),
        onHistory: actions.openHistory,
      }))
  },
  activity: () => null,
  // 窄屏把预览和边界放到输入条上方；宽屏它们仍在时间线/结果卡里。
  context: ({ room, actions }) => h(StudioContextDock, { room, onRead: actions.readArtifact }),
  transcript: ({ room, members, actions, state }) => {
    return h(Fragment, null,
      h(StudioTranscript, {
        key: `transcript-${room.id}`,
        room,
      members,
      engines: state?.engines ?? [],
      hideKinds: [],
      delivery: room.delivery ?? null,
      onDecision: actions.answerDecision,
      onApproveContract: actions.approveContract,
      onRework: actions.rework,
      onChoose: actions.chooseHuman,
      onReadArtifact: actions.readArtifact,
      onReworkStage: (stage) => actions.rework(stage, ''),
      onApproval: actions.approval,
      onAllowSite: async (host, reason, stage) => {
        const result = await actions.allowSite(host, reason, stage)
        if (result?.ok === false) {
          actions.notice?.(result?.error ?? '边界没能改')
          return result
        }
        // 边界改完再跑这一步：复核没拿到结论就再叫复核，其它按当前目标重试。
        if (room.needsYou?.needs === 'review-timeout') return actions.verify(stage)
        return actions.retry(stage, '')
      },
      onForgetMemory: actions.forgetMemory,
      onHistory: actions.openHistory,
      // 示例房是给人看的成品，不接“接着做”这种会开真一轮的动作。
      onContinue: room.demo === true ? null : actions.continueGoal,
      hasEarlier: room.window?.hasEarlier === true,
      onLoadEarlier: () => actions.loadEarlier?.(),
      onNotice: actions.notice,
      onAnswerCard: actions.answerCard,
      onCancelQueue: actions.cancelQueue,
      onSteerQueue: actions.steerQueue,
      onKeepPromise: room.demo !== true && (room.promise === undefined || room.promise === null)
        ? () => actions.keepPromise({
          text: stripAttachmentTags(room.goal ?? room.workRound?.goal ?? '').trim(),
          schedule: DEFAULT_PROMISE_SCHEDULE,
        })
        : null,
      // 样例房不接退回：它是给人看的成品，不是一个真的能改的房间。
      onRewind: room.demo === true ? null : (stage, note) => actions.rewind(stage, note),
      onDiscussChat: (() => {
        const seed = returnToChatSeed(room)
        return seed === null ? null : () => actions.startChat(seed)
      })(),
      }),
      h(StudioCommandPalette, { key: `palette-${room.id}`, room, actions }),
    )
  },
  presence: () => null,
  // 只有交付过的一轮，输入框才是下一轮的目标；停下的一轮，下一句是接着这一轮说。
  canStartRound: ({ room }) => idleDelivered(room),
  composerPlaceholder: ({ room, members }) => {
    if (roundStatusOf(room) === ROUND_STATUS.stopped) return '接着这一轮说点什么…'
    if (roomStatusOf(room) === 'idle') return '说说下一轮要做什么…'
    const active = (room.stages ?? []).findIndex(stage => stage.state === 'active')
    if (room.lastPlannerDecision?.kind === 'human' && room.lastPlannerDecision?.stage === active) {
      return '把缺的信息发给这一步…'
    }
    const lead = (members ?? []).find(member => member.role === 'lead' || member.roleKind === 'planner')
    return `对${lead?.name ?? '规划师'}说…`
  },
  typing: ({ room, members }) => {
    const line = studioTyping(room, members ?? [])
    // 谁在做已经归在上面的说话人里；这一行只报进度，不再写一遍角色。
    return line === null ? null : h(TypingLine, { detail: line.detail })
  },
}
