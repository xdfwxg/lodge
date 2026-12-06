import { createElement as h } from 'react'
import { stripAttachmentTags } from '../../../shared/attachments.js'
import { goalStatusOf } from '../../../shared/goal.js'
import { GOAL_STATE_WORD } from '../../../shared/product-copy.js'
import { GOAL_STATUS } from '../../../shared/states.js'
import { dateTimeOf } from '../view-format.js'

export const roundStatusOf = round => {
  if (round?.status === 'completed') return '已交付'
  if (round?.status === 'active') return '进行中'
  if (round?.status === 'planning') return '待决定'
  if (round?.status === 'rejected') return '已退回'
  if (round?.status === 'failed') return '没做成'
  if (round?.status === 'superseded') return '已作废'
  if (round?.status === 'stopped') return '已停止'
  return '待开始'
}

export const roundNameOf = (round, index) => round?.name || round?.goal || `第 ${index + 1} 轮`

const toneOf = round => (
  round?.status === 'completed' ? 'done'
    : ['rejected', 'failed', 'superseded', 'stopped'].includes(round?.status) ? 'quiet'
      : 'active'
)

const isOpen = round => round?.status === 'active' || round?.status === 'planning'

export const orderedRounds = rounds => [...(rounds ?? [])].sort((a, b) => (
  (a.ordinal ?? 0) - (b.ordinal ?? 0) || (a.startedAt ?? 0) - (b.startedAt ?? 0)
))

// 同一目标的轮次收在一组：承诺的每一期是同一个目标下的不同轮，历史里不该看起来像几件不同的事。
export const goalGroupsOf = rounds => {
  const groups = []
  const byKey = new Map()
  for (const round of orderedRounds(rounds)) {
    const id = typeof round?.goalId === 'string' && round.goalId !== '' ? round.goalId : `round:${round?.id ?? ''}`
    let group = byKey.get(id)
    if (group === undefined) {
      const goal = stripAttachmentTags(round?.goal ?? '').trim()
      group = {
        id,
        goalId: typeof round?.goalId === 'string' && round.goalId !== '' ? round.goalId : null,
        title: goal || roundNameOf(round, groups.length),
        rounds: [],
      }
      byKey.set(id, group)
      groups.push(group)
    }
    group.rounds.push(round)
  }
  return groups
}

export const goalStatusTextOf = rounds => GOAL_STATE_WORD[goalStatusOf(rounds)] ?? ''

export const matchesGoalGroup = (group, query = '') => {
  const needle = String(query ?? '').trim().toLowerCase()
  if (needle === '') return true
  const haystack = [
    group?.title ?? '',
    ...(Array.isArray(group?.rounds) ? group.rounds : []).flatMap(round => [round?.name ?? '', round?.goal ?? '']),
  ].join(' ').toLowerCase()
  return haystack.includes(needle)
}

export const goalGroupsOfQuery = (rounds, query = '') => (
  goalGroupsOf(rounds).filter(group => matchesGoalGroup(group, query))
)

const goalToneOf = rounds => {
  const status = goalStatusOf(rounds)
  if (status === GOAL_STATUS.done) return 'done'
  if (status === GOAL_STATUS.open) return 'active'
  return 'quiet'
}

const roundRow = (round, index, onOpenRound, currentGoalId = null) => h('li', {
  key: round.id,
  className: 'crew-project-phase',
  'data-state': toneOf(round),
  ...(currentGoalId !== null && round.goalId === currentGoalId ? { 'data-current': 'true' } : {}),
},
h('button', {
  type: 'button',
  className: 'crew-project-phase-button',
  onClick: () => onOpenRound(round.roomId, isOpen(round) ? null : round.id),
},
h('span', { className: 'crew-project-phase-index', 'aria-hidden': 'true' }, String(round.ordinal ?? index + 1)),
h('span', { className: 'crew-project-phase-copy' },
  h('b', null, roundNameOf(round, index)),
  (() => {
    const goal = stripAttachmentTags(round?.goal ?? '').trim()
    return goal === '' || goal === roundNameOf(round, index) ? null : h('span', null, goal)
  })()),
h('span', { className: 'crew-project-phase-state' }, roundStatusOf(round))))

const goalGroupRow = (group, onOpenRound, currentGoalId = null) => {
  const current = currentGoalId !== null && group.goalId === currentGoalId
  const head = [
    h('span', { key: 'title', className: 'crew-project-goal-title' }, group.title),
    h('span', { key: 'meta', className: 'crew-project-goal-meta' }, `${current ? '当前 · ' : ''}${group.rounds.length} 次 · ${goalStatusTextOf(group.rounds)}`),
  ]
  // 最近的一轮排在最前面：打开历史先看到这次做到哪了，更早的收在下面。
  const recentFirst = group.rounds.slice().sort((a, b) => (
    (b.ordinal ?? 0) - (a.ordinal ?? 0) || (b.startedAt ?? 0) - (a.startedAt ?? 0)
  ))
  const runRow = round => h('li', { key: round.id, className: 'crew-project-goal-run' },
    h('button', {
      type: 'button',
      onClick: () => onOpenRound(round.roomId, isOpen(round) ? null : round.id),
    },
    h('span', { className: 'crew-project-goal-run-date' }, dateTimeOf(round.startedAt)),
    h('span', { className: 'crew-project-goal-run-name' }, `第 ${round.ordinal ?? ''} 轮`),
    h('span', { className: 'crew-project-goal-run-state' }, roundStatusOf(round))))
  const latest = recentFirst.slice(0, 5)
  const older = recentFirst.slice(5)
  const runs = [
    h('ol', { key: 'runs', className: 'crew-project-goal-runs', 'aria-label': '同一目标的各轮' }, latest.map(runRow)),
    older.length === 0
      ? null
      : h('details', { key: 'runs-more', className: 'crew-project-goal-runs-more' },
        h('summary', null, `更早的 ${older.length} 次`),
        h('ol', { className: 'crew-project-goal-runs', 'aria-label': '更早的各轮' }, older.map(runRow))),
  ].filter(Boolean)
  const props = {
    key: group.id,
    className: 'crew-project-goal',
    'data-state': goalToneOf(group.rounds),
    ...(current ? { 'data-current': 'true' } : {}),
  }
  // 当前目标展开；旧目标收成一行，点开再看它的各轮。
  return current
    ? h('li', props, h('div', { className: 'crew-project-goal-head' }, ...head), ...runs)
    : h('li', props,
      h('details', { className: 'crew-project-goal-details' },
        h('summary', { className: 'crew-project-goal-head crew-project-goal-summary' }, ...head),
        ...runs))
}

export const RoundList = ({ rounds = [], onOpenRound, label = '轮次', currentGoalId = null, query = '' }) => {
  const ordered = orderedRounds(rounds)
  const indexById = new Map(ordered.map((round, index) => [round.id, index]))
  return h('ol', {
    className: 'crew-project-phases',
    'aria-label': label,
  }, goalGroupsOf(ordered).filter(group => matchesGoalGroup(group, query)).map(group => (
    group.rounds.length === 1
      ? roundRow(group.rounds[0], indexById.get(group.rounds[0].id) ?? 0, onOpenRound, currentGoalId)
      : goalGroupRow(group, onOpenRound, currentGoalId)
  )))
}
