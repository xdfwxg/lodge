import { createElement as h } from 'react'
import { Speaker } from '../../message-cards.js'
import { stepHeadingAt } from '../../../../shared/step-label.js'
import { handoffSentenceOf } from '../../../../shared/handoff-card.js'

const targetsOf = value => (
  Array.isArray(value)
    ? value.filter(id => typeof id === 'string' && id !== '')
    : (typeof value === 'string' && value !== '' ? [value] : [])
)

// 交接卡不是普通聊天气泡：头部从 from/to/step 结构化字段画，
// @ 药丸只认 to 的成员，不再从正文里猜名字。
export function HandoffCard({ room, byId, message, member = null }) {
  const meta = message.meta ?? {}
  const to = targetsOf(meta.to)
  const names = to.map(id => byId?.[id]?.name ?? id)
  const stageIndex = Number.isInteger(meta.stage)
    ? meta.stage
    : (typeof message.stepId === 'string'
      ? room?.stages?.findIndex(stage => stage?.stepId === message.stepId) ?? -1
      : -1)
  const stepLabel = stepHeadingAt(room?.stages, stageIndex, { title: message.stepTitle, maxTitle: 80 })
  const sentence = typeof meta.sentence === 'string' && meta.sentence.trim() !== ''
    ? meta.sentence.trim()
    : handoffSentenceOf(message.text, names)
  const from = byId?.[meta.from] ?? member
  return h('div', { className: 'crew-msg crew-msg-chat crew-handoff-card' },
    h('div', { className: 'crew-msg-body' },
      h(Speaker, { member: from, ts: message.ts, time: false, station: false }),
      h('div', { className: 'crew-handoff-surface' },
        h('div', { className: 'crew-handoff-head' },
          to.length === 0
            ? null
            : h('span', { className: 'crew-handoff-targets' },
              to.map((id, index) => h('span', { key: id, className: 'crew-handoff-target' },
                index === 0 ? null : h('span', { className: 'crew-handoff-target-sep', 'aria-hidden': 'true' }, '、'),
                h('span', { className: 'crew-mention' }, `@${byId?.[id]?.name ?? id}`)))),
          stepLabel === '' ? null : h('span', { className: 'crew-handoff-step' }, stepLabel)),
        h('p', { className: 'crew-handoff-line' }, sentence === '' ? message.text : sentence))))
}
