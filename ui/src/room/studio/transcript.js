import { Fragment, createElement as h, useMemo } from 'react'
import { Speaker } from '../../message-cards.js'
import { goalIdOf } from '../../../../shared/goal.js'
import { buildTimeline, dedupeChatStreams } from '../timeline-model.js'
import { humanNoteKeys, isDuplicateHumanRework } from '../human-note.js'
import { downloadDeliveryRecord } from './delivery-record.js'
import { downloadReproBundle } from './repro-bundle.js'
import { renderStudioMessage } from './message-view.js'
import { isChainMessage, isSummaryReceiptOf } from '../message-view.js'
import { HumanGateCard, humanGateOf } from './human-gate.js'
import { PendingDecisionCard } from './pending-decision.js'
import { ContractCard } from './contract-card.js'
import { MergeConflictCard, mergeConflictOf } from './merge-conflict.js'
import { DeliveryCard } from './delivery-card.js'
import { BoundaryCard } from './boundary-card.js'
import { ApprovalCard } from '../../approval-card.js'
import { ProcessGroup } from './process-group.js'
import { RoomReview } from '../room-review.js'
import { IconAction } from '../../primitives.js'
import { DownloadIcon } from '../../icons.js'
import { scopeIsValid } from '../../../../shared/attempt.js'
import { stagesCompletedOf } from '../../../../shared/room-status.js'
import { messageOrderOf } from '../../../../shared/message-order.js'
import { stepHeadingAt } from '../../../../shared/step-label.js'

const isVisibleNotice = message => (
  message?.kind === 'system' && message.meta?.kind === 'notice' && message.meta.show === true
)

// 只有阶段回执留在后台账本；交接是谁交给谁，属于主时间线，不能藏。
const isProcessMessage = message => (
  message?.kind === 'stage_conclusion' ||
  (message?.kind === 'system' && message.meta?.kind === 'stage')
)

// items 是主链；消息只补卡片细节和过程组。没有 item 的聊天不进时间线。
export const itemsTimelineOf = ({ items, messages, stages = [], currentRoundId = null }) => {
  if (!Array.isArray(items)) return messages
  const byId = new Map(messages.map(message => [message.id, message]))
  const selected = []
  const seen = new Set()
  const stageOf = index => (Number.isInteger(index) ? stages?.[index] ?? null : null)
  const add = (message, stepId = null, stepTitle = null) => {
    if (message === null || message === undefined || seen.has(message.id)) return
    seen.add(message.id)
    selected.push(stepId === null ? message : {
      ...message,
      stepId,
      ...(typeof stepTitle === 'string' && stepTitle !== '' ? { stepTitle } : {}),
    })
  }
  for (const item of items) {
    if (item === null || item === undefined) continue
    if (item.kind === 'plan' || item.kind === 'decision' || item.kind === 'result') continue
    if (item.kind === 'handoff') {
      const from = typeof item.from === 'string' ? item.from : null
      const to = Array.isArray(item.to)
        ? item.to.filter(value => typeof value === 'string' && value !== '')
        : (typeof item.to === 'string' && item.to !== '' ? [item.to] : [])
      if (from === null || to.length === 0) continue
      // 收尾回执由结果卡接手，不再占一条交接卡。
      if (isSummaryReceiptOf({ to, text: item.summary })) continue
      add({
        id: item.id,
        kind: 'handoff',
        from,
        to,
        text: item.summary ?? '',
        ts: item.at ?? 0,
        seq: item.seq ?? 0,
        stageIndex: Number.isInteger(item.stageIndex) ? item.stageIndex : null,
      }, item.stepId ?? null, item.stepTitle ?? null)
      continue
    }
    const ref = item.detailRef?.id ?? item.source?.id
    const message = typeof ref === 'string' ? byId.get(ref) : undefined
    const stage = stageOf(message?.meta?.stage)
    if (message !== undefined) add(message, item.stepId ?? stage?.stepId ?? null, item.stepTitle ?? stage?.title ?? null)
  }
  for (const message of messages) {
    if (seen.has(message.id)) continue
    // 交接只认 item 事件；旧 system message 不再参与主链。
    if (message.meta?.kind === 'handoff') continue
    // “加载更早”会带进上一轮的消息；它们的阶段序号属于旧轮，不能拿来放进当前步骤。
    const fromEarlierRound = typeof currentRoundId === 'string' && currentRoundId !== ''
      && typeof message.workRoundId === 'string' && message.workRoundId !== ''
      && message.workRoundId !== currentRoundId
    const stage = fromEarlierRound ? null : stageOf(message.meta?.stage)
    if (message.kind === 'activity' || message.kind === 'rework' || message.kind === 'question') {
      add(message, stage?.stepId ?? null, stage?.title ?? null)
      continue
    }
    // 阶段回执和需要人看的系统提示仍进主链；交接由 items 提供，不再从消息里补。
    if (message.kind === 'system' && isChainMessage(message)) {
      add(message, stage?.stepId ?? null, stage?.title ?? null)
    }
  }
  const orderOf = message => (
    Number.isFinite(message.ts) ? message.ts : (Number.isFinite(message.seq) ? message.seq : 0)
  )
  return selected.sort((a, b) => orderOf(a) - orderOf(b))
}

// 同一条状态提示重复出现时，只留最后一次；前面的已经被后一次取代。
export const dedupeSystemNotices = messages => {
  const latest = new Map()
  for (const message of messages) {
    if (isVisibleNotice(message)) latest.set(message.text, message.id)
  }
  return messages.filter(message => !isVisibleNotice(message) || latest.get(message.text) === message.id)
}

// 一屏只推一个决定：合并冲突 > 外部确认 > 合同 > 人工关口 > 规划师分叉。
// 其余排队，处理完眼前这张，下一张自然出现。
export const decisionQueueOf = ({
  room,
  approvals = 0,
  canAnswer = true,
  canChoose = true,
  canMerge = true,
} = {}) => {
  const queue = []
  if (canMerge && mergeConflictOf(room) !== null) queue.push('merge')
  if (approvals > 0) queue.push('approval')
  const contract = room?.workRound?.plan?.contract ?? null
  if (room?.workRound?.contractApproval === 'pending' && contract !== null) queue.push('contract')
  if (canChoose && humanGateOf(room) !== null) queue.push('human')
  if (canAnswer && room?.pendingDecision?.status === 'open') queue.push('decision')
  return queue
}

// 工作室时间线就是一条聊天记录：规划师排期、交接、执行、验收、退回都在同一条线上，
// 不切章节、不截窗口、不隐藏阶段结论；细节挂在各自的消息里，需要时再展开。
export function StudioTranscript({
  room,
  members,
  engines = [],
  onDecision = null,
  onApproveContract = null,
  onAnswerCard = null,
  onCancelQueue = null,
  onSteerQueue = null,
  onKeepPromise = null,
  onDiscussChat = null,
  onRewind = null,
  onRework = null,
  onChoose = null,
  onReadArtifact = null,
  onOpenRoom = null,
  onReworkStage = null,
  onApproval = null,
  onAllowSite = null,
  onForgetMemory = null,
  onNotice = null,
  onHistory = null,
  onContinue = null,
  hasEarlier = false,
  onLoadEarlier = null,
  hideKinds = [],
  delivery = null,
}) {
  // 引擎是成员名旁边的次级信息，不替代名字；示例房不摆这一层。
  const byId = useMemo(() => {
    const labels = new Map((engines ?? []).map(item => [item.id, item.name ?? item.id]))
    return Object.fromEntries(members.map(member => {
      const engine = member?.body?.engine
      const label = room?.demo === true || typeof engine !== 'string' || engine === ''
        ? ''
        : labels.get(engine) ?? engine
      return [member.id, label === '' ? member : { ...member, engineLabel: label }]
    }))
  }, [members, engines, room?.demo])
  const rawMessages = useMemo(() => {
    const list = dedupeSystemNotices(
      dedupeChatStreams(room.messages).slice().sort((a, b) => messageOrderOf(a) - messageOrderOf(b)),
    )
    // 目标是用户说的话：房间从 API、定时任务或评测创建时没有这条消息，补一条放在最前面。
    // 用户自己说过同一句就不再补，避免重复。
    const goal = String(room.workRound?.goal ?? room.goal ?? '').trim()
    if (goal === '') return list
    if (list.some(message => message.authorId === 'you' && String(message.text ?? '').trim() === goal)) return list
    return [{
      id: `goal:${room.workRound?.id ?? room.id}`,
      kind: 'chat',
      authorId: 'you',
      text: goal,
      ts: Number.isFinite(room.workRound?.startedAt) ? room.workRound.startedAt : 0,
      seq: 0,
      meta: { goal: true },
    }, ...list]
  }, [room.messages, room.workRound?.goal, room.workRound?.startedAt, room.workRound?.id, room.goal, room.id])
  const roomItems = Array.isArray(room.items) ? room.items : null
  const currentStepId = useMemo(() => {
    const stages = Array.isArray(room.stages) ? room.stages : []
    const active = stages.find(stage => stage?.state === 'active' && typeof stage.stepId === 'string')
    if (active !== undefined) return active.stepId
    const last = [...(roomItems ?? [])].reverse().find(item => (
      typeof item?.stepId === 'string' && item.kind !== 'plan' && item.kind !== 'result'
    ))
    return last?.stepId ?? null
  }, [room.stages, roomItems])
  const messages = useMemo(() => itemsTimelineOf({
    items: roomItems,
    messages: rawMessages,
    stages: Array.isArray(room.stages) ? room.stages : [],
    currentRoundId: room.workRound?.id ?? null,
  }), [roomItems, rawMessages, room.stages, room.workRound?.id])
  const timeline = useMemo(() => buildTimeline(messages), [messages])
  const hidden = useMemo(() => new Set(hideKinds), [hideKinds])
  const finished = stagesCompletedOf(room)
  // 链的最前面留一行指向历史：同一目标做过几次，或者之前还有别的目标。
  const goalId = goalIdOf(room)
  const currentRoundId = room?.workRound?.id ?? null
  const rounds = Array.isArray(room?.rounds) ? room.rounds : []
  const earlierRuns = goalId === null
    ? 0
    : rounds.filter(round => round?.goalId === goalId && round.id !== currentRoundId).length
  const olderGoalKeys = new Set()
  for (const round of rounds) {
    if (round?.id === currentRoundId) continue
    if (goalId !== null && round?.goalId === goalId) continue
    olderGoalKeys.add(round?.goalId ?? `round:${round?.id ?? ''}`)
  }
  const historyLabel = earlierRuns > 0
    ? `这件事之前做过 ${earlierRuns} 次 · 看历史`
    : olderGoalKeys.size > 0
      ? `更早的目标 ${olderGoalKeys.size} 个 · 看历史`
      : ''
  const historyFold = typeof onHistory !== 'function' || historyLabel === ''
    ? null
    : h('button', {
      key: 'goal-history-fold',
      type: 'button',
      className: 'crew-history-fold',
      onClick: () => onHistory(),
    }, historyLabel)
  const earlierMessages = hasEarlier === true && typeof onLoadEarlier === 'function'
    ? h('button', {
      key: 'load-earlier',
      type: 'button',
      className: 'crew-history-fold',
      onClick: () => onLoadEarlier(),
    }, '加载更早的记录')
    : null
  // 同一个人把同一句话既写进聊天又从证据里回来时，只留聊天那一句。
  const renderable = useMemo(() => {
    const normalize = text => String(text ?? '')
      .replace(/^\s*(?:(?:PASS|REJECT)\b|不通过|通过)(?=[\s:：\-/]|$)[\s:：\-/]*/i, '')
      .replace(/[`*_~]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    const chatKey = message => `${message.authorId}|${normalize(message.text)}`
    const chats = new Set(messages.filter(message => message.kind === 'chat').map(chatKey))
    const chatTexts = messages.filter(message => message.kind === 'chat').map(message => normalize(message.text))
    const verdicts = new Set(messages.filter(message => message.kind === 'verdict').map(chatKey))
    const consumed = new Set(messages
      .filter(message => message.kind === 'verdict' && typeof message.meta?.evidenceId === 'string')
      .map(message => message.meta.evidenceId))
    // 一回合里成员可能先说过程、再说结果；每个证据只留它前面最后一句，过程话不刷屏。
    const keepChats = new Set()
    const evidenceAuthors = new Set(messages.filter(message => message.kind === 'evidence' && message.authorId).map(message => message.authorId))
    for (const message of messages) {
      if (message.kind !== 'evidence' || !message.authorId) continue
      const chat = [...messages].reverse().find(item => (
        item.kind === 'chat' &&
        item.authorId === message.authorId &&
        (item.ts ?? 0) <= (message.ts ?? 0)
      ))
      if (chat !== undefined) keepChats.add(chat.id)
    }
    // 人的重做标记和 human-context 是同一条输入；主时间线只留带“补充上下文”的那一条。
    const humanNotes = humanNoteKeys(messages)
    // 结论之后再回来的总结属于上一轮，不再横在已交付和结果卡之间。
    const conclusionIndex = finished
      ? messages.reduce((last, message, index) => (message.kind === 'conclusion' ? index : last), -1)
      : -1
    return messages.filter((message, index) => {
      if (conclusionIndex >= 0 && index > conclusionIndex) return false
      // 结论就是下面那张结果卡；不再用一条同目标的气泡说第二遍。
      if (finished && message.kind === 'conclusion') return false
      // 工作式聊天只留人和成员说的话；交接卡和交接链上的系统消息例外。
      if (message.kind === 'handoff') return true
      if (message.kind === 'system' || message.authorId === 'system' || message.meta?.authorKind === 'system') return isChainMessage(message)
      if (isDuplicateHumanRework(message, humanNotes)) return false
      if (message.kind === 'chat' && evidenceAuthors.has(message.authorId) && !keepChats.has(message.id)) return false
      if (message.kind === 'evidence') {
        if (consumed.has(message.id)) return false
        const plain = normalize(message.text)
        if (chats.has(chatKey(message))) return false
        // 证据文本可能被截断；只要它是某条成员结果的前缀，就不再重复。
        if (plain.length >= 40 && chatTexts.some(text => text.startsWith(plain))) return false
      }
      if (message.kind === 'chat' && verdicts.has(chatKey(message))) return false
      // 验收员的话只留结论卡，不再重复一条长聊天。
      if (message.kind === 'chat' && byId[message.authorId]?.roleKind === 'verifier') return false
      return true
    })
  }, [messages, byId, finished])

  const send = (message, grouped = false) => renderStudioMessage({
    room,
    byId,
    message,
    timeline,
    grouped,
    onAnswerCard,
    onCancelQueue,
    onSteerQueue,
    onOpenRoom,
    onAllowSite,
    onNotice,
  })
  // 目标是用户说的话，放在这一轮最前面；它是用户消息，不是系统标题。
  const goalMessage = rawMessages.find(message => message.meta?.goal === true) ?? null
  const goalNode = goalMessage === null
    ? null
    : h('div', { key: 'room-goal', className: 'studio-timeline' }, send(goalMessage))
  // 系统交接和阶段回执留在后台账本，不进房间；房间里只有三个角色和结果卡。
  const lastActivityId = [...messages].reverse().find(message => message.kind === 'activity')?.id ?? null
  const renderMessages = list => {
    const rendered = []
    let pending = []
    // 同一个人的连续输出合成一个说话块：只画一次名字，多出来的消息接着往下排。
    // 中间夹着过程组、换人、或者隔了五分钟，就重新起一块。
    let lastAuthor = null
    let lastAt = null
    const flush = () => {
      if (pending.length === 0) return
      const member = byId[pending[0].authorId] ?? null
      // 认不出是谁的旧活动不领一行说话人：摘要里保留“成员”这个兜底名字。
      const startsBlock = member !== null && pending[0].authorId !== lastAuthor
      // 过程组是新说话人的第一件事时，先画说话人，再把操作收在这一块下面；
      // 后面的聊天接着这块走，不再重复一次名字。
      if (startsBlock) {
        rendered.push(h(Speaker, {
          key: `speaker-${pending[0].id}`,
          member,
          ts: pending[0].ts,
          time: false,
          station: false,
        }))
      }
      rendered.push(h(ProcessGroup, {
        key: `process-${pending[0].id}`,
        room,
        activities: pending,
        member,
        isLatest: pending[pending.length - 1].id === lastActivityId,
        onForgetMemory,
        showMember: !startsBlock,
      }))
      lastAuthor = member === null ? null : pending[0].authorId
      lastAt = member === null ? null : pending[pending.length - 1].ts
      pending = []
    }
    for (const message of list) {
      if (isProcessMessage(message)) continue
      if (hidden.has(message.kind)) continue
      if (message.kind === 'activity') {
        if (pending.length > 0 && pending[pending.length - 1].authorId !== message.authorId) flush()
        pending.push(message)
        continue
      }
      flush()
      const author = typeof message.authorId === 'string'
        ? message.authorId
        : (typeof message.from === 'string' ? message.from : null)
      const at = Number.isFinite(message.ts) ? message.ts : null
      const grouped = author !== null && author === lastAuthor
        && (at === null || lastAt === null || at - lastAt <= 5 * 60_000)
      const content = send(message, grouped)
      if (content !== null && content !== undefined) {
        rendered.push(content)
        lastAuthor = author
        lastAt = at
      }
    }
    flush()
    return rendered
  }

  // 长任务窗口：当前步骤展开；过去步骤折叠成一行，点开仍是完整交接卡；未来只报数量。
  const stages = Array.isArray(room.stages) ? room.stages : []
  const stageIndexByStep = new Map(stages
    .map((stage, index) => [stage?.stepId, { index, title: stage?.title }])
    .filter(([stepId]) => typeof stepId === 'string'))
  const stageWindows = stages
    .filter(stage => typeof stage?.stepId === 'string' && Number.isFinite(stage?.activatedAt))
    .sort((a, b) => a.activatedAt - b.activatedAt)
  const stepAt = ts => {
    if (!Number.isFinite(ts)) return null
    let stepId = null
    for (const stage of stageWindows) {
      if (ts >= stage.activatedAt) stepId = stage.stepId
    }
    return stepId
  }
  const preludeMessages = []
  const currentMessages = []
  const pastGroups = new Map()
  for (const message of renderable) {
    // 没有 item stepId 的聊天/过程按发生时间落回当时的步骤；开工前的排在整条历史前面。
    const stepId = typeof message.stepId === 'string'
      ? message.stepId
      : stepAt(message.ts)
    if (stepId === null) {
      preludeMessages.push(message)
      continue
    }
    if (currentStepId === null || stepId === currentStepId) {
      currentMessages.push(message)
      continue
    }
    if (!pastGroups.has(stepId)) pastGroups.set(stepId, [])
    pastGroups.get(stepId).push(message)
  }
  const currentIndex = stages.findIndex(stage => stage?.stepId === currentStepId)
  const future = currentIndex < 0
    ? []
    : stages.slice(currentIndex + 1)
      .filter(stage => typeof stage?.stepId === 'string' && !pastGroups.has(stage.stepId))
  const items = []
  const grouped = pastGroups.size > 0 || future.length > 0
  if (!grouped) {
    items.push(...renderMessages([...preludeMessages, ...currentMessages]))
  } else {
    items.push(...renderMessages(preludeMessages))
    let fallbackIndex = 0
    for (const [stepId, list] of pastGroups) {
      const step = stageIndexByStep.get(stepId) ?? null
      const index = step?.index ?? fallbackIndex
      fallbackIndex += 1
      const title = step?.title ?? list[0]?.stepTitle ?? '这一步'
      const heading = stepHeadingAt(stages, index, { title }) || '这一步'
      // 交接卡是链的骨架，任何一步都不折；只收起工作、聊天和过程组。
      const handoffs = list.filter(message => message.kind === 'handoff')
      const rest = list.filter(message => message.kind !== 'handoff')
      if (handoffs.length > 0) items.push(...renderMessages(handoffs))
      if (rest.length > 0) {
        items.push(h('details', {
          key: `step-history:${stepId}`,
          className: 'crew-fold crew-step-history',
        },
        h('summary', null, `${heading}的记录已收起`),
        ...renderMessages(rest)))
      }
    }
    items.push(...renderMessages(currentMessages))
    if (future.length > 0) {
      items.push(h('div', {
        key: 'step-future',
        className: 'crew-system crew-step-future',
      }, `后面还有 ${future.length} 步`))
    }
  }

  // 开工前的边界卡：这一轮能碰什么、本机保护检查过没有，和回执读同一份轮次事实。
  const boundary = room.workRound?.boundary ?? null
  const activeIndex = (room.stages ?? []).findIndex(stage => stage.state === 'active')
  const roomMessages = Array.isArray(room.messages) ? room.messages : []
  const pendingApprovals = (room.approvals ?? []).filter(approval => (
    approval.state === 'pending' && scopeIsValid(approval.scope, { room, messages: roomMessages })
  ))
  const approvalCards = pendingApprovals.slice(0, 1).map(approval => h(ApprovalCard, {
    key: approval.id,
    approval,
    onDecide: decision => onApproval?.(approval.id, decision),
  }))
  // 下载是次要动作：和聊天室结论卡的复制键一样，悬停才出现，平时不占一条。
  const closingActions = delivery === null
    ? h('div', { key: 'room-actions', className: 'studio-room-closing-wrap crew-msg-wrap studio-room-closing-only' },
      h('div', { className: 'crew-hover-actions crew-conclusion-actions' },
        h(IconAction, {
          icon: DownloadIcon,
          label: '下载交付记录',
          onClick: () => { downloadDeliveryRecord(room) },
        })))
    : null
  // 结果就是这一轮时间线的最后一条；看完结果可以直接在下面开下一轮。
  if (finished) {
    return h(Fragment, null,
      earlierMessages,
      goalNode,
      historyFold,
      h('div', { className: 'studio-timeline studio-result-timeline' },
        boundary === null ? null : h(BoundaryCard, { key: 'boundary', boundary, collapsed: true }),
        ...items,
        h(RoomReview, { key: 'room-review', room, finished: true }),
        h('div', { key: 'room-closing', className: 'studio-result' },
          delivery === null
            ? closingActions
            : h('div', { className: 'studio-room-closing-wrap crew-msg-wrap' },
              h(DeliveryCard, {
                delivery,
                onDiscussChat,
                onKeepPromise,
                onContinue: typeof onContinue === 'function' ? onContinue : null,
                onDownload: () => { downloadDeliveryRecord(room) },
                // 交付卡代表最后一份交付：退回的是最后一个交付步骤，不是收尾的结论步骤。
                onRewind: (() => {
                  if (typeof onRewind !== 'function') return null
                  const stages = room.stages ?? []
                  const at = stages.map(stage => stage.kind).lastIndexOf('deliverable')
                  return at < 0 ? null : note => onRewind(at, note)
                })(),
                onRead: onReadArtifact,
                onDownloadRepro: () => { downloadReproBundle(room, delivery) },
              })))))
  }
  // 一次只推一张要人拍的卡；其余只报数量，处理完眼前这张下一张自然出现。
  const decisionQueue = decisionQueueOf({
    room,
    approvals: pendingApprovals.length,
    canAnswer: typeof onDecision === 'function',
    canChoose: typeof onChoose === 'function' || typeof onRework === 'function',
    canMerge: typeof onReworkStage === 'function',
  })
  const primaryDecision = decisionQueue[0] ?? null
  const queuedDecisionCount = decisionQueue.slice(1)
    .reduce((sum, key) => sum + (key === 'approval' ? pendingApprovals.length : 1), 0) +
    (primaryDecision === 'approval' ? Math.max(0, pendingApprovals.length - 1) : 0)
  const primaryDecisionCard = primaryDecision === 'merge'
    ? h(MergeConflictCard, { key: `merge-${activeIndex}`, room, onRework: onReworkStage })
    : primaryDecision === 'approval'
      ? (approvalCards[0] ?? null)
      : primaryDecision === 'contract'
        ? h(ContractCard, { key: 'contract', room, onApprove: onApproveContract })
        : primaryDecision === 'human'
          ? h(HumanGateCard, { key: `human-gate-${activeIndex}`, room, onChoose, onRework })
          : primaryDecision === 'decision'
            ? h(PendingDecisionCard, { key: 'pending-decision', room, onAnswer: onDecision })
            : null
  return h(Fragment, null,
    earlierMessages,
    goalNode,
    historyFold,
    boundary === null ? null : h('div', { className: 'studio-timeline' }, h(BoundaryCard, { key: 'boundary', boundary })),
    h('div', { className: 'studio-timeline' }, ...items),
    primaryDecisionCard,
    queuedDecisionCount > 0
      ? h('div', { key: 'decision-queue', className: 'crew-system' },
        `还有 ${queuedDecisionCount} 件事等你处理，先处理眼前这个。`)
      : null)
}
