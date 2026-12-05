import { createElement as h } from 'react'
import { renderSharedMessage, resolveMember } from '../message-view.js'
import { ChatLine, Speaker } from '../../message-cards.js'
import { HandoffCard } from './handoff-card.js'
import { QuestionCard } from '../question-card.js'
import { splitVerdictText } from './verdict-text.js'
import { ChecksLine } from './checks-view.js'
import { cardStateOf } from '../../../../shared/attempt.js'
import { judgmentOf } from '../../../../shared/judgment.js'
import { homeRelative } from '../../home-path.js'
import { DenialAllow } from './denial-allow.js'

const SEVERITY_LABEL = { blocker: '阻断', major: '重要', minor: '次要' }
const VERDICT_SUMMARY_LIMIT = 72

// 判定首句可能是一整段解释；卡片先给一眼能读完的一句，完整理由折在下面。
const clipVerdictSummary = value => {
  const text = String(value ?? '').trim()
  const chars = [...text]
  return chars.length > VERDICT_SUMMARY_LIMIT
    ? `${chars.slice(0, VERDICT_SUMMARY_LIMIT).join('')}…`
    : text
}

// 工作室就是聊天：成员说什么就是一条消息，细节（命令、输出、改动）折在消息下面。
const fold = (label, text) => (
  typeof text !== 'string' || text.trim() === ''
    ? null
    : h('details', { className: 'crew-fold crew-msg-fold' },
      h('summary', null, label),
      h('pre', { className: 'crew-code' }, text))
)

export const renderStudioMessage = ({
  room,
  byId,
  message,
  timeline,
  onAnswerCard = null,
  onCancelQueue = null,
  onSteerQueue = null,
  onOpenRoom = null,
  onAllowSite = null,
}) => {
  const member = resolveMember(room, byId, message)

  if (message.kind === 'verdict' && message.meta?.human === true) return null

  const chat = (text, extra = null, key = message.id, fromId = null) => h('div', { key, className: 'crew-msg-wrap' },
    h(ChatLine, {
      message: { ...message, text, ...(fromId === null ? {} : { authorId: fromId }) },
      member: fromId === null ? member : byId[fromId] ?? member,
      humanName: typeof room?.humanName === 'string' ? room.humanName : '',
    }),
    extra)

  // 规划师的排期是一条消息，步骤直接读得出来。
  if (message.kind === 'plan') return chat(message.text)

  // 交接卡是结构化视图：头部的 @ 和步骤来自 from/to/step，不从正文猜。
  if (message.kind === 'system' && message.meta?.kind === 'handoff') {
    const fromId = typeof message.meta?.from === 'string' && byId[message.meta.from] !== undefined
      ? message.meta.from
      : null
    return h('div', { key: message.id, className: 'crew-msg-wrap' },
      h(HandoffCard, {
        room,
        byId,
        message,
        member: fromId === null ? member : byId[fromId],
      }))
  }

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

  // 证据和验收都是成员的话；改动折在下面。
  if (message.kind === 'evidence') {
    const meta = message.meta ?? {}
    const detail = typeof meta.diff === 'string' ? meta.diff : ''
    if (message.authorId === 'system') {
      return h('div', { key: message.id, className: 'crew-msg-wrap' },
        h('div', { className: 'crew-system' }, homeRelative(message.text ?? '')),
        fold('改动明细', detail))
    }
    return chat(message.text ?? '', fold('改动明细', detail))
  }

  if (message.kind === 'verdict') {
    const judgment = judgmentOf(message)
    const source = judgment === null ? message.text : (judgment.reason || message.text)
    const verdict = splitVerdictText(source)
    const passed = judgment !== null ? judgment.decision === 'pass' : message.meta?.pass === true
    const summary = verdict.summary || (passed ? '符合这一步的要求。' : '这一步还不行，需要重做。')
    const text = clipVerdictSummary(summary)
    const reason = text === summary ? '' : summary
    const findings = judgment?.findings ?? []
    const action = String(judgment?.actionRequired ?? '').trim()
    const protectedFiles = Array.isArray(judgment?.protectedFiles) ? judgment.protectedFiles : []
    const needsAction = action !== '' && !/^(无|none|n\/a|null)$/i.test(action)
    return h('div', { key: message.id, className: 'crew-msg crew-msg-chat' },
      h('div', { className: 'crew-msg-body' },
        h(Speaker, { member, ts: message.ts, time: false, station: false }),
        h('div', { className: 'crew-verdict-card', 'data-pass': passed ? 'true' : 'false' },
          h('div', { className: 'crew-verdict-head' },
            h('span', { className: 'crew-verdict-tag' }, passed ? '通过' : '退回'),
            h('span', { className: 'crew-verdict-text' }, text,
              findings.length === 0
                ? null
                : h('span', { className: 'crew-verdict-findings' },
                  findings.slice(0, 3).map(finding => h('span', {
                    key: `${finding.title}-${finding.severity}`,
                    className: 'crew-verdict-finding',
                  }, `${SEVERITY_LABEL[finding.severity] ?? finding.severity} · ${finding.title}`))),
              protectedFiles.length === 0
                ? null
                : h('span', { className: 'crew-verdict-protected' }, `关键文件已确认：${protectedFiles.join('、')}`))),
          // 检查结果是这一票的正文，不再只藏在提示词里。
          h(ChecksLine, { checks: message.meta?.acceptanceChecks ?? [] })),
        fold('理由', [reason, verdict.detail].filter(Boolean).join('\n\n') || (needsAction ? `要你做：${action}` : ''))))
  }

  // 工厂日志不进房间：需要看过程时去交付详情或诊断里找。
  if (message.kind === 'activity_steps' || message.kind === 'activity') return null

  if (message.kind === 'chat' && message.authorId !== 'you') {
    return h(ChatLine, {
      key: message.id,
      message,
      member,
      humanName: typeof room?.humanName === 'string' ? room.humanName : '',
    })
  }

  // 出网被清单挡住：拒绝旁边只有一个动作——把这个网站加进这间房，再跑这一步。
  if (message.kind === 'system' && message.meta?.kind === 'denial'
    && String(message.meta.operation ?? '').startsWith('network-') && typeof onAllowSite === 'function') {
    const target = String(message.meta.target ?? '')
    const host = target.includes(':') ? target.slice(0, target.lastIndexOf(':')) : target
    const stage = Number.isInteger(room?.needsYou?.stage)
      ? room.needsYou.stage
      : (Array.isArray(room?.stages) ? room.stages.findIndex(item => item.state === 'active') : -1)
    const line = renderSharedMessage({ room, byId, message, onAnswerCard, onCancelQueue, onSteerQueue })
    if (host === '' || stage < 0 || room?.needsYou === null || room?.needsYou === undefined) return line
    return h('div', { key: message.id, className: 'crew-system-wrap' },
      line,
      h(DenialAllow, { host, onAllow: reason => onAllowSite(host, reason, stage) }))
  }
  return renderSharedMessage({ room, byId, message, onAnswerCard, onCancelQueue, onSteerQueue })
}
