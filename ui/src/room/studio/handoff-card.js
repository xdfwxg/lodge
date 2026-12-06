import { createElement as h } from 'react'
import { Speaker } from '../../message-cards.js'
import { FilePathText } from '../../primitives.js'
import { stepHeadingAt } from '../../../../shared/step-label.js'
import { handoffSentenceOf } from '../../../../shared/handoff-card.js'

const targetsOf = value => (
  Array.isArray(value)
    ? value.filter(id => typeof id === 'string' && id !== '')
    : (typeof value === 'string' && value !== '' ? [value] : [])
)

// 交接卡不是普通聊天气泡：头部从 item 的 from/to/step 画，
// @ 药丸只认 to 的成员，不再从正文里猜名字。
export function HandoffCard({
  room,
  byId,
  item,
  grouped = false,
  onOpenFile = null,
  fileRoot = '',
}) {
  const to = targetsOf(item.to)
  const names = to.map(id => byId?.[id]?.name ?? id)
  const stageIndex = typeof item.stepId === 'string'
    ? room?.stages?.findIndex(stage => stage?.stepId === item.stepId) ?? -1
    : (Number.isInteger(item.stageIndex) ? item.stageIndex : -1)
  const stepLabel = stepHeadingAt(room?.stages, stageIndex, { title: item.stepTitle, maxTitle: 80 })
  const sentence = handoffSentenceOf(item.text ?? item.summary ?? '', names)
  return h('div', { className: `crew-msg crew-msg-chat crew-handoff-card${grouped ? ' crew-msg-grouped' : ''}` },
    h('div', { className: 'crew-msg-body' },
      grouped ? null : h(Speaker, { member: byId?.[item.from] ?? null, ts: item.at, time: false, station: false }),
      h('div', { className: 'crew-handoff-surface' },
        h('div', { className: 'crew-handoff-head' },
          to.length === 0
            ? null
            : h('span', { className: 'crew-handoff-targets' },
              to.map((id, index) => h('span', { key: id, className: 'crew-handoff-target' },
                index === 0 ? null : h('span', { className: 'crew-handoff-target-sep', 'aria-hidden': 'true' }, '、'),
                h('span', { className: 'crew-mention' }, `@${byId?.[id]?.name ?? id}`)))),
          stepLabel === '' ? null : h('span', { className: 'crew-handoff-step' }, stepLabel)),
        h('p', { className: 'crew-handoff-line' },
          h(FilePathText, {
            text: sentence === '' ? (item.text ?? item.summary ?? '') : sentence,
            onOpenFile,
            fileRoot,
          })))))
}
