import { createElement as h, useMemo, useState } from 'react'
import { ApprovalCard } from '../../approval-card.js'
import { ChatLine } from '../../message-cards.js'
import { CopyButton, IconAction } from '../../primitives.js'
import { CopyIcon } from '../../icons.js'
import { StudioIcon } from '../type-icons.js'
import { isChainMessage, renderSharedMessage } from '../message-view.js'
import { buildTimeline, dedupeChatStreams } from '../timeline-model.js'
import { hostLabelOf } from '../host.js'
import { chatStudioSeed } from '../../room-seeds.js'
import { fileOpenerOf } from '../../file-links.js'
import { ChatOpeningCard } from './opening-card.js'
import { HandoffBriefReview } from '../handoff-brief-review.js'
import { scopeIsValid } from '../../../../shared/attempt.js'

const TIME_GAP = 5 * 60 * 1000
const timeLabel = ts => {
  const date = new Date(ts)
  const now = new Date()
  const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  if (date.toDateString() === now.toDateString()) return time
  const year = date.getFullYear() === now.getFullYear() ? '' : `${date.getFullYear()}年`
  return `${year}${date.getMonth() + 1}月${date.getDate()}日 ${time}`
}

// 结论卡的主动作。真实房间在执行前先让人确认交接简报里的分歧；没有分歧就直接进。
// 合同审批仍由平台的 approval:'human' 拦住，这里是交接简报这一层。
function ConclusionAction({ message, room, onExecute, onStartStudio }) {
  const [reviewing, setReviewing] = useState(false)
  const [reviewed, setReviewed] = useState(false)
  const brief = message.meta?.handoffBrief ?? null
  const needsReview = Array.isArray(brief?.disagreements) && brief.disagreements.length > 0
  if (typeof onExecute !== 'function' || room.live !== true) {
    return typeof onStartStudio === 'function' && room.live !== true
      ? h(IconAction, {
        icon: StudioIcon,
        label: '转成工作室',
        onClick: () => onStartStudio(chatStudioSeed({
          room,
          conclusion: message.text,
          handoffBrief: message.meta?.handoffBrief,
          conclusionId: message.id,
        })),
      })
      : null
  }
  if (needsReview && reviewing) {
    return h('div', { className: 'crew-conclusion-review' },
      h(HandoffBriefReview, {
        handoffBrief: brief,
        reviewed,
        onReviewed: setReviewed,
        sourceName: room.name ?? '',
      }),
      h('div', { className: 'crew-state-actions' },
        h('button', {
          type: 'button',
          className: 'crew-ghost',
          onClick: () => setReviewing(false),
        }, '再聊聊'),
        h('button', {
          type: 'button',
          className: 'crew-accept',
          disabled: reviewed !== true,
          onClick: () => onExecute(message.id, { handoffBriefReviewed: true }),
        }, '按这个开工')))
  }
  return h('button', {
    type: 'button',
    className: 'crew-link crew-conclusion-execute',
    onClick: () => {
      if (needsReview) {
        setReviewing(true)
        return
      }
      onExecute(message.id)
    },
  }, '开始执行')
}

function Timeline({
  room,
  members,
  onApproval,
  onAnswerCard = null,
  onCancelQueue = null,
  onSteerQueue = null,
  onStartStudio = null,
  onExecute = null,
  onOpenRoom = null,
  onNotice = null,
  hideKinds = [],
}) {
  const byId = useMemo(() => Object.fromEntries(members.map(member => [member.id, member])), [members])
  const messages = useMemo(() => dedupeChatStreams(room.messages), [room.messages])
  const timeline = useMemo(() => buildTimeline(messages), [messages])
  const fileRoot = typeof room?.repoPath === 'string' ? room.repoPath : ''
  const onOpenFile = fileOpenerOf(room, onNotice)

  const timeMarks = new Map()
  let previousTs = null
  for (const message of messages) {
    if (typeof message.ts !== 'number') continue
    if (previousTs !== null && message.ts - previousTs >= TIME_GAP) timeMarks.set(message.id, message.ts)
    previousTs = message.ts
  }

  const renderMessage = message => {
    const content = message.kind === 'chat_conclusion'
      ? h('div', { key: message.id, className: 'crew-msg-wrap crew-conclusion-wrap' },
        h(ChatLine, {
          message,
          member: byId[message.authorId] ?? { id: 'lodge', name: hostLabelOf(room), title: '' },
          onOpenFile,
          fileRoot,
        }),
        h('div', { className: 'crew-hover-actions crew-conclusion-actions' },
          h(ConclusionAction, {
            message,
            room,
            onExecute,
            onStartStudio,
          }),
          // 复制在最右边：它是这张卡的次要动作，位置稳定，不随主按钮变化。
          h(CopyButton, {
            text: message.text,
            label: '复制结论',
            copiedLabel: '已复制',
            className: 'crew-icon-action',
            icon: CopyIcon,
          })))
      : message.kind === 'chat' && message.meta?.opening === true
        ? h(ChatOpeningCard, {
          key: message.id,
          message,
          member: byId[message.authorId] ?? { id: 'lodge', name: hostLabelOf(room), title: '' },
          room,
        })
        : message.kind === 'chat' && typeof message.meta?.openRoomId === 'string'
          ? h('div', { key: message.id, className: 'crew-msg-wrap' },
            h(ChatLine, {
              message,
              member: byId[message.authorId] ?? { id: 'lodge', name: hostLabelOf(room), title: '' },
              onOpenFile,
              fileRoot,
            }),
            typeof onOpenRoom === 'function'
              ? h('button', {
                type: 'button',
                className: 'crew-link crew-conclusion-convert',
                onClick: () => onOpenRoom(message.meta.openRoomId),
              }, message.meta.openRoomName === undefined ? '打开这间房' : `打开：${message.meta.openRoomName}`)
              : null)
          : renderSharedMessage({ room, byId, message, onAnswerCard, onCancelQueue, onSteerQueue, onOpenFile, fileRoot })
    if (content === null) return null
    const mark = timeMarks.get(message.id)
    return mark === undefined
      ? content
      : [h('div', { key: `time-${message.id}`, className: 'crew-time' }, timeLabel(mark)), content]
  }

  const roomMessages = Array.isArray(room.messages) ? room.messages : []
  const pendingApprovals = (room.approvals ?? []).filter(approval => (
    approval.state === 'pending' && scopeIsValid(approval.scope, { room, messages: roomMessages })
  ))
  const hidden = new Set(['activity', ...hideKinds])
  const meaningful = timeline.visible.filter(message => {
    if (hidden.has(message.kind)) return false
    if (message.kind === 'system' || message.meta?.authorKind === 'system') return isChainMessage(message)
    return true
  })
  return [
    ...meaningful.map(renderMessage).flat().filter(Boolean),
    ...pendingApprovals
      .slice(0, 1)
      .map(approval => h(ApprovalCard, {
        key: approval.id,
        approval,
        onDecide: decision => onApproval(approval.id, decision),
      })),
    pendingApprovals.length > 1
      ? h('div', { key: 'approval-queue', className: 'crew-system' },
        `还有 ${pendingApprovals.length - 1} 个操作待确认，先处理眼前这个。`)
      : null,
  ].filter(Boolean)
}

export { Timeline }
