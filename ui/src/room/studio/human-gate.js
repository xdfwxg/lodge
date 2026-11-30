import { Fragment, createElement as h, useState } from 'react'
import { DecisionCard, DecisionOption } from '../decision-card.js'
import { verdictPassed } from '../../../../shared/judgment.js'

// 规划师用结构化 options 交给人的动作；界面不再从自然语言里猜 A/B/C。
const optionsOf = judgment => (
  Array.isArray(judgment.options)
    ? judgment.options.slice(0, 3).filter(option => (
      option !== null &&
      typeof option === 'object' &&
      typeof option.id === 'string' &&
      typeof option.title === 'string' &&
      (option.action === 'accept' || option.action === 'rework')
    ))
    : []
)

// 规划师把这一步交给人以后，界面要给出一个明确动作，而不是只剩输入框。
// 闸门存不存在由服务端的 needsYou 说（stop.js 那一份）；界面只把这一步画出来，不再自己推。
export const humanGateOf = room => {
  const need = room?.needsYou
  if (need === null || need === undefined || need.kind !== 'decision') return null
  const stages = Array.isArray(room?.stages) ? room.stages : []
  const index = Number.isInteger(need.stage) ? need.stage : stages.findIndex(stage => stage.state === 'active')
  if (index < 0 || stages[index] === undefined || room?.state !== 'active') return null
  // 完成关：最后一票没有一位有实测记录的验收员，平台不自动收口，请人看过结果再定。
  if (need.pendingSignoff === true) {
    return {
      stage: index,
      title: typeof need.label === 'string' && need.label !== '' ? need.label : '这一步的验收没有实测记录',
      reason: `第 ${index + 1} 步「${stages[index].title ?? ''}」的结果已经好了；按结果完成还是退回重做，由你定。`,
      actionRequired: '',
      rejected: false,
      signoff: true,
      options: [
        {
          id: 'signoff-accept',
          title: '按这个结果完成',
          detail: '这一轮就算交付，记录里会写清是你确认的。',
          action: 'accept',
          text: '按这个结果完成',
        },
        {
          id: 'signoff-rework',
          title: '退回重做',
          detail: '让执行官按这一步的要求再做一次。',
          action: 'rework',
          text: '',
        },
      ],
    }
  }
  const decision = room.lastPlannerDecision
  if (decision?.stage !== index || decision?.kind !== 'human') return null
  const messages = Array.isArray(room.messages) ? room.messages : []
  const latest = [...messages].reverse()
    .find(message => message.kind === 'verdict' && (message.meta?.stage ?? 0) === index)
  if (latest === undefined || (latest.id ?? latest.seq) !== decision.verdictId) return null
  const judgment = decision.judgment ?? {}
  const actionRequired = typeof judgment.actionRequired === 'string' ? judgment.actionRequired : ''
  // 验收员退回过也能选“直接判通过”：那是人放行，不是验收通过，房里会留记录。
  const rejected = verdictPassed(latest) !== true
  return {
    stage: index,
    title: stages[index].title ?? '',
    reason: typeof judgment.reason === 'string' ? judgment.reason : '',
    actionRequired,
    rejected,
    options: optionsOf(judgment),
  }
}

export function HumanGateCard({ room, onChoose = null, onRework = null }) {
  const gate = humanGateOf(room)
  const [note, setNote] = useState('')
  const [selected, setSelected] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  if (gate === null || (onChoose === null && onRework === null)) return null
  const choose = async (action, text) => {
    if (busy) return
    setBusy(true)
    setError(null)
    const result = onChoose === null
      ? await onRework(gate.stage, text)
      : await onChoose(gate.stage, action, text)
    setBusy(false)
    if (result === null || result?.ok === false) {
      // 平台说了为什么不能继续（例如这一步已被验收退回），就照原话说，不吞成一句“再试一次”。
      setError(result?.error ?? '没能继续，再试一次')
      return
    }
    setNote('')
  }
  const chosen = gate.options.find(option => option.id === selected) ?? null
  const canSubmit = busy === false && (chosen !== null || note.trim() !== '')
  const submit = () => {
    if (!canSubmit) return
    void choose(chosen === null ? 'rework' : chosen.action, chosen === null ? note : chosen.text)
  }
  return h(Fragment, null,
    h(DecisionCard, {
      kicker: `待你决定 · 第 ${gate.stage + 1} 步`,
      title: gate.title,
      lead: gate.options.length > 0
        ? ''
        : gate.actionRequired || '看看这一步哪里还不够，把要改的写在下面。',
      roomDecision: true,
      label: '轮到你决定',
      footer: h('button', {
        type: 'button',
        className: 'crew-accept',
        disabled: !canSubmit,
        onClick: submit,
      }, busy ? '正在继续…' : '按这个继续'),
    },
    gate.options.length === 0
      ? null
      : h('div', { className: 'crew-decision-options', role: 'radiogroup', 'aria-label': '可选方向' },
        gate.options.map(option => h(DecisionOption, {
          key: option.id,
          title: option.title,
          detail: option.detail,
          selected: selected === option.id,
          disabled: busy,
          onSelect: () => {
            setSelected(option.id)
            setNote('')
          },
        }))),
    h('div', { className: 'crew-decision-input' },
      h('textarea', {
        className: 'crew-goal-input',
        rows: 2,
        'aria-label': '补充要改什么',
        placeholder: '或者，写下你想怎么做',
        value: note,
        disabled: busy,
        onChange: event => {
          setNote(event.target.value)
          setSelected(null)
        },
      }),
      error === null ? null : h('p', { className: 'crew-field-hint', role: 'alert', 'data-tone': 'error' }, error)),
    gate.rejected === true && gate.options.some(option => option.action === 'accept')
      ? h('p', { className: 'crew-field-hint' }, '验收员退回过这一步。选接受就是由你放行，房里会记下这次放行。')
      : null,
    gate.reason === ''
      ? null
      : h('details', { className: 'crew-fold crew-decision-why' },
        h('summary', null, '为什么'),
        h('p', null, gate.reason))))
}
