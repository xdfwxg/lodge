import { createElement as h } from 'react'
import { ActivityLine, ChatLine, Markdown } from '../message-cards.js'
import { IconAction, MentionText } from '../primitives.js'
import { CloseIcon, ReturnIcon } from '../icons.js'
import { QuestionCard } from './question-card.js'
import { hostLabelOf } from './host.js'
import { cardStateOf } from '../../../shared/attempt.js'
import { formatAttachmentBytes, splitAttachmentTags } from '../../../shared/attachments.js'
import { DEFAULT_HUMAN_NAME } from '../../../shared/human-profile.js'

// 共享层只处理两种房型都存在的消息；专属类型由各自的渲染器先接管。

// 交接链上的系统消息要显示；其余系统小字不占时间线。
// 只留让人安心、知道下一步的交接；技术性提醒留在交付卡里，不占时间线。
const CHAIN_KINDS = new Set(['gate', 'handoff', 'stage'])
// 一次停下只留一张收据：复核没跑完时，整轮收口那一张进时间线，逐次经过收在它自己的“经过”里。
// 单回合的停止记录仍留在账本里，不单独占一行。
const RECEIPT_KINDS = new Set(['review_timeout'])

// 验收通过后结果卡接手；收尾回执只留在账本里，不重复占一行。
export const isSummaryReceiptOf = ({ to, text } = {}) => {
  const targets = Array.isArray(to) ? to : (typeof to === 'string' && to !== '' ? [to] : [])
  return targets.includes('planner') && /^(全部验收员通过|验收通过：)/.test(String(text ?? ''))
}

export const isChainMessage = message => {
  // 交接是系统发的，落库时会带 authorKind；新入口按这个标记判，不靠猜。
  if (message?.kind !== 'system' && message?.meta?.authorKind !== 'system') return false
  // 显式标了不展示的账本消息，不进时间线。
  if (message?.meta?.show === false) return false
  if (message?.meta?.kind === 'handoff'
    && isSummaryReceiptOf({ to: message?.meta?.to, text: message?.text })) return false
  if (CHAIN_KINDS.has(message?.meta?.kind)) return true
  if (RECEIPT_KINDS.has(message?.meta?.kind)) return true
  // 需要人处理的错误要看得见；自动重试和后台噪音不显示。
  return message?.meta?.kind === 'notice' && message.meta.show === true
}

// 只有真实成员才做药丸；@you 这类不是成员，保持普通文字。
export const mentionNamesOf = room => [
  ...(room?.members ?? []).flatMap(item => [item.name, item.body?.name]),
  hostLabelOf(room),
  '所有人',
].filter(value => typeof value === 'string' && value !== '')

export const resolveMember = (room, byId, message) => (
  byId[message.authorId]
  ?? (message.authorId === 'lodge' ? { id: 'lodge', name: hostLabelOf(room), title: '' } : undefined)
  ?? (message.authorId === 'webhook' ? { id: 'webhook', name: '外部事件', title: '' } : undefined)
  ?? (message.authorId === 'system' ? { name: '系统', title: '' } : undefined)
)

export const renderSharedMessage = ({
  room,
  byId,
  message,
  onAnswerCard = null,
  onCancelQueue = null,
  onSteerQueue = null,
  onOpenFile = null,
  fileRoot = '',
}) => {
  const member = resolveMember(room, byId, message)
  const mentionNames = mentionNamesOf(room)
  if (message.kind === 'question') {
    const messages = Array.isArray(room?.messages) ? room.messages : []
    return h(QuestionCard, {
      key: message.id,
      message,
      member,
      onAnswer: onAnswerCard,
      state: cardStateOf(room, message, messages),
    })
  }
  if (message.kind === 'system' || message.kind === 'child_result') {
    // 条件已经恢复的提示不再占时间线：房间里只留还需要人处理的事。
    if (message.meta?.resolved === true) return null
    const attempts = Array.isArray(message.meta?.attempts) ? message.meta.attempts : []
    return h('div', {
      key: message.id,
      className: 'crew-system',
      'data-chain': message.meta?.kind === 'handoff' ? 'handoff' : undefined,
    },
    h(MentionText, { text: message.text, mentions: mentionNames }),
    // 逐次现场属于这张收据的详情：谁、什么时候、怎么停的，说一遍就够。
    attempts.length === 0
      ? null
      : h('details', { className: 'crew-fold crew-system-attempts' },
        h('summary', null, '经过'),
        h('ul', null, attempts.map((attempt, index) => h('li', { key: `${attempt.at ?? index}:${index}` }, attempt.text ?? '')))))
  }
  if (message.kind === 'activity') return h(ActivityLine, { key: message.id, message })
  if (message.kind === 'rework' && message.meta?.auto === true) {
    return h('div', { key: message.id, className: 'crew-system' }, message.text)
  }
  if (message.authorId === 'you') {
    if (message.meta?.cancelled === true) {
      return h('div', { key: message.id, className: 'crew-system' }, '已撤回一条排队消息。')
    }
    const humanName = typeof room?.humanName === 'string' ? room.humanName.trim() : ''
    const parsed = splitAttachmentTags(message.text)
    const listed = Array.isArray(message.meta?.attachments) ? message.meta.attachments : []
    const attachments = listed.length > 0 ? listed : parsed.attachments
    const direct = Array.isArray(message.meta?.direct)
      ? message.meta.direct.filter(name => typeof name === 'string' && name !== '')
      : []
    return h('div', { key: message.id, className: 'crew-human' },
      direct.length === 0
        ? null
        : h('span', { className: 'crew-human-label' }, `直接问 ${direct.join('、')}`),
      message.kind === 'human-context'
        ? h('span', { className: 'crew-human-label' }, '补充上下文')
        : direct.length > 0 || humanName === '' || humanName === DEFAULT_HUMAN_NAME
          ? null
          : h('span', { className: 'crew-human-name' }, humanName),
      h('div', { className: 'bt-ububble' },
        attachments.length === 0
          ? null
          : h('div', { className: 'crew-attachment-list' },
            attachments.map(item => item.kind === 'image'
              ? h('a', {
                key: item.name,
                className: 'crew-attachment-image',
                href: `/api/attachments/${item.name}`,
                target: '_blank',
                rel: 'noreferrer',
              },
              h('img', { src: `/api/attachments/${item.name}`, alt: item.title ?? item.name, loading: 'lazy' }))
              : h('span', { key: item.name, className: 'crew-attachment-file' },
                h('span', { className: 'crew-attachment-dot', 'aria-hidden': 'true' }),
                h('span', { className: 'crew-attachment-name' }, item.title ?? item.name),
                item.bytes === undefined ? null : h('span', { className: 'crew-attachment-size' }, formatAttachmentBytes(item.bytes))))),
        parsed.text === ''
          ? null
          : h(Markdown, {
            text: parsed.text,
            variant: 'compact',
            mentions: mentionNames,
            onOpenFile,
            fileRoot,
          })),
      message.meta?.queueId === undefined
        ? null
        : h('div', { className: 'crew-queue-actions' },
          h('span', null, '排队中'),
          h('div', { className: 'crew-hover-actions' },
            onCancelQueue === null
              ? null
              : h(IconAction, { icon: CloseIcon, label: '撤回', onClick: () => onCancelQueue(message.meta.queueId) }),
            onSteerQueue === null
              ? null
              : h(IconAction, { icon: ReturnIcon, label: '插话', onClick: () => onSteerQueue(message.meta.queueId) }))),
      // 成员正忙被拒的那句话：先摆在这里，等它空出来再发；不是基座队列，所以没有撤回。
      message.meta?.pending === true
        ? h('div', { className: 'crew-queue-actions' }, h('span', null, '排队中'))
        : message.meta?.sendFailed === true
          ? h('div', { className: 'crew-queue-actions', 'data-tone': 'bad' }, h('span', null, '没发出去'))
          : null)
  }
  return h(ChatLine, {
    key: message.id,
    message,
    member,
    mentions: mentionNames,
    humanName: typeof room?.humanName === 'string' ? room.humanName : '',
    onOpenFile,
    fileRoot,
  })
}
