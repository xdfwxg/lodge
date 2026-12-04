import { createElement as h } from 'react'

// 方案被退回三次后停在等人的卡片：原因用普通人的话说，主动作按“谁能改”来定。
// 规划师自己能改的不让用户抄话；目标或机器的问题才交给用户。
const ACTIONS = {
  planner: {
    label: '让它再改一版',
    hint: '让规划师按这条原因再提交一版。',
    message: '方案按刚才的原因再改一版，不要再问我。',
  },
  goal: {
    label: '补充一句',
    hint: '目标要改一句：在下面说清要改什么。',
    focus: true,
  },
  machine: {
    label: '修好了，再试一版',
    hint: '这台机器修好后，再让它提交一版。',
    message: '机器这边已经处理好了，再提交一版方案。',
  },
}

export function PlanBlockCard({ room = null, onSend = null, onSupplement = null, onStop = null }) {
  const block = room?.planBlock ?? null
  if (block === null || typeof block !== 'object') return null
  const reason = typeof block.plain === 'string' ? block.plain.trim() : ''
  if (reason === '') return null
  const action = ACTIONS[block.fix] ?? ACTIONS.planner
  const primary = () => {
    if (action.focus === true) {
      if (typeof onSupplement === 'function') onSupplement()
      return
    }
    if (typeof onSend === 'function') onSend(action.message)
  }
  return h('section', {
    className: 'studio-plan-block',
    'aria-label': '方案没通过',
    // 岛的「去处理」按这个标记滚到要拍的卡。
    'data-room-decision': 'plan-block',
  },
    h('div', { className: 'studio-plan-block-head' }, h('b', null, '方案没通过')),
    h('p', { className: 'studio-plan-block-reason' }, reason),
    h('p', { className: 'crew-field-hint' }, block.repeated === true && (block.fix ?? 'planner') === 'planner'
      ? '同一条原因又出现了；再交一版，或者补充目标。'
      : action.hint),
    h('div', { className: 'studio-plan-block-actions' },
      h('button', {
        type: 'button',
        className: 'crew-accept',
        onClick: primary,
      }, action.label),
      typeof onStop === 'function'
        ? h('button', { type: 'button', className: 'crew-ghost', onClick: onStop }, '先停下')
        : null))
}
