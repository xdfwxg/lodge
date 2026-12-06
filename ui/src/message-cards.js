import { createElement as h } from 'react'
import { MarkdownText } from './primitives.js'
import { MD, timeOf } from './view-format.js'
import { stanceLabelOf } from '../../shared/chat-stances.js'
import { RoleIcon } from './room/role-icon.js'
import { emphasizeImportant } from './emphasis.js'
import { homeRelative } from './home-path.js'

// 两种房型共用的消息呈现：说话人、正文、活动行。房型专属卡片各自留在 room/<mode>/。

function Markdown({ text, variant, mentions = null, onOpenFile = null, fileRoot = '' }) {
  return h(MarkdownText, { text, labels: MD, variant, mentions, onOpenFile, fileRoot })
}

function Speaker({ member, ts, time = true, station = true }) {
  const stance = stanceLabelOf(member?.stance)
  return h('div', { className: 'crew-speaker' },
    member === undefined || member === null ? null : h(RoleIcon, { member }),
    h('span', { className: 'crew-speaker-name' }, member?.name ?? '—'),
    typeof member?.engineLabel === 'string' && member.engineLabel !== ''
      ? h('span', { className: 'crew-speaker-engine' }, member.engineLabel)
      : null,
    stance === '' ? null : h('span', { className: 'crew-speaker-stance' }, stance),
    station ? h('span', { className: 'crew-speaker-station' }, member?.title ?? '') : null,
    time ? h('span', { className: 'crew-speaker-time' }, timeOf(ts)) : null)
}

function ActivityLine({ message }) {
  return h('div', { className: 'crew-activity', 'data-ok': message.meta?.ok !== false },
    h('span', { className: 'crew-activity-dot' }),
    h('span', { className: 'crew-activity-text' }, message.text),
    h('span', { className: 'crew-activity-time' }, timeOf(message.ts)))
}

// 模型有时把用户写成内部 id @you，还可能后面跟了名字。显示层统一收口：
// 有名字就只留名字，没名字就删掉这个称呼；中文标点前面的 @you 也要认出来。
export const humanMentionText = (text, name = '') => {
  const value = String(text ?? '')
  if (!/@you\b/i.test(value)) return value
  const plain = String(name ?? '').trim()
  const escaped = plain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`(^|[\\s，。；：、！？,.;:!?])@you\\b(?:\\s*${escaped})?`, 'gi')
  const replaced = value.replace(pattern, (_whole, before) => (plain === '' ? before : `${before}${plain}`))
  return replaced.trim()
}

const splitTopic = text => {
  const match = text.match(/^(.*?)【([^】]*)】(.*)$/s)
  return match === null ? null : { before: match[1], topic: match[2], after: match[3] }
}

function ChatTopicText({ text, topic = false, mentions = null, onOpenFile = null, fileRoot = '' }) {
  const parts = topic ? splitTopic(text) : null
  return parts === null
    ? h(Markdown, { text, mentions, onOpenFile, fileRoot })
    : h('span', null, parts.before, h('strong', { className: 'crew-chat-topic' }, parts.topic), parts.after)
}

// 规划师的三行计划用换行分开；Markdown 默认把单换行并成一段。
const planBreaks = value => (
  /^\*\*(?:做什么|完成标准)[：:]\*\*/m.test(value)
    ? value.replace(/\n(?=\*\*[^*\n]+[：:]\*\*)/g, '\n\n')
    : value
)

function ChatLine({
  message,
  member,
  mentions = null,
  humanName = '',
  grouped = false,
  onOpenFile = null,
  fileRoot = '',
}) {
  const streaming = message.meta?.streaming === true
  const raw = streaming ? String(message.text ?? '') : emphasizeImportant(message.text)
  const text = homeRelative(planBreaks(humanMentionText(raw, humanName)))
  // 成员正忙时人说的话不会丢：先在原地摆着，等它空出来再发。
  const pending = message.meta?.pending === true
    ? { text: '排队中', tone: 'wait' }
    : message.meta?.sendFailed === true ? { text: '没发出去', tone: 'bad' } : null
  return h('div', { className: `crew-msg crew-msg-chat${grouped ? ' crew-msg-grouped' : ''}` },
    h('div', { className: 'crew-msg-body' },
      grouped ? null : h(Speaker, { member, ts: message.ts, time: false, station: false }),
      h('div', {
        className: streaming ? 'bt-bubble crew-streaming' : 'bt-bubble',
      }, h(ChatTopicText, {
        text,
        topic: message.meta?.opening === true,
        mentions,
        onOpenFile,
        fileRoot,
      })),
      pending === null
        ? null
        : h('div', { className: 'crew-msg-pending', role: 'status', 'data-tone': pending.tone }, pending.text)))
}

export { Markdown, Speaker, ActivityLine, ChatLine, ChatTopicText }
