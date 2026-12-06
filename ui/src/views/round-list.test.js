import assert from 'node:assert/strict'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import test from 'node:test'
import { RoundList, goalGroupsOf, goalGroupsOfQuery, goalStatusTextOf } from './round-list.js'

const round = (id, ordinal, goalId, over = {}) => ({
  id,
  ordinal,
  goalId,
  goal: '每周挑 5 个项目',
  status: 'completed',
  startedAt: ordinal * 1000,
  ...over,
})

test('rounds of one goal are grouped even when other goals sit between them', () => {
  const groups = goalGroupsOf([
    round('r1', 1, 'goal-1'),
    round('r2', 2, 'goal-2', { goal: '修登录' }),
    round('r3', 3, 'goal-1'),
  ])
  assert.equal(groups.length, 2)
  assert.deepEqual(groups[0].rounds.map(item => item.id), ['r1', 'r3'])
  assert.deepEqual(groups[1].rounds.map(item => item.id), ['r2'])
  assert.equal(groups[0].goalId, 'goal-1')
})

test('a round without a goal id stays on its own', () => {
  const groups = goalGroupsOf([
    round('r1', 1, null),
    round('r2', 2, null),
  ])
  assert.equal(groups.length, 2)
  assert.equal(groups[0].goalId, null)
})

test('the group heading uses the goal status word', () => {
  assert.equal(goalStatusTextOf([{ status: 'completed' }, { status: 'active' }]), '进行中')
  assert.equal(goalStatusTextOf([{ status: 'completed' }]), '已交付')
  assert.equal(goalStatusTextOf([{ status: 'failed' }]), '未完成')
  assert.equal(goalStatusTextOf([{ status: 'superseded' }]), '已作废')
})

test('the current goal is marked in history', () => {
  const html = renderToStaticMarkup(h(RoundList, {
    rounds: [round('r1', 1, 'goal-1'), round('r2', 2, 'goal-1', { status: 'active' })],
    onOpenRound: () => {},
    currentGoalId: 'goal-1',
  }))
  assert.match(html, /data-current="true"/)
  assert.match(html, /当前 · 2 次 · 进行中/)
})

test('a single current round is marked too', () => {
  const html = renderToStaticMarkup(h(RoundList, {
    rounds: [round('r1', 1, 'goal-1')],
    onOpenRound: () => {},
    currentGoalId: 'goal-1',
  }))
  assert.match(html, /data-current="true"/)
})

test('older goals fold into one line while the current goal stays open', () => {
  const html = renderToStaticMarkup(h(RoundList, {
    rounds: [
      round('r1', 1, 'goal-old', { goal: '旧目标' }),
      round('r2', 2, 'goal-old', { goal: '旧目标' }),
      round('r3', 3, 'goal-1', { goal: '当前目标' }),
      round('r4', 4, 'goal-1', { goal: '当前目标' }),
    ],
    onOpenRound: () => {},
    currentGoalId: 'goal-1',
  }))
  const details = html.match(/<details[\s\S]*?<\/details>/g) ?? []
  assert.equal(details.length, 1)
  assert.match(details[0], /旧目标/)
  assert.doesNotMatch(details[0], /当前目标/)
  assert.match(html, /当前 · 2 次/)
})

test('a long-running goal shows its latest runs first and folds the rest', () => {
  const rounds = Array.from({ length: 7 }, (_, index) => round(`r${index + 1}`, index + 1, 'goal-1'))
  const html = renderToStaticMarkup(h(RoundList, {
    rounds,
    onOpenRound: () => {},
    currentGoalId: 'goal-1',
  }))
  const more = html.match(/<details[^>]*crew-project-goal-runs-more[\s\S]*?<\/details>/)?.[0] ?? ''
  assert.match(more, /更早的 2 次/)
  assert.match(more, /第 1 轮/)
  assert.match(more, /第 2 轮/)
  assert.doesNotMatch(more, /第 7 轮/)
  assert.ok(html.indexOf('第 7 轮') < html.indexOf('第 3 轮'), 'latest run comes first')
})

test('history search matches a goal or a round title', () => {
  const rounds = [
    round('r1', 1, 'goal-1', { goal: '修登录' }),
    round('r2', 2, 'goal-2', { goal: '导出报告' }),
    round('r3', 3, 'goal-1', { goal: '修登录' }),
  ]
  assert.equal(goalGroupsOfQuery(rounds, '修登录').length, 1)
  assert.equal(goalGroupsOfQuery(rounds, '导出').length, 1)
  assert.equal(goalGroupsOfQuery(rounds, '不存在').length, 0)
  const html = renderToStaticMarkup(h(RoundList, {
    rounds,
    onOpenRound: () => {},
    query: '导出',
  }))
  assert.match(html, /导出报告/)
  assert.doesNotMatch(html, /修登录/)
})

test('a multi-run goal renders as one group with its runs', () => {
  const html = renderToStaticMarkup(h(RoundList, {
    rounds: [round('r1', 1, 'goal-1'), round('r2', 2, 'goal-1', { status: 'active' })],
    onOpenRound: () => {},
  }))
  assert.match(html, /每周挑 5 个项目/)
  assert.match(html, /2 次 · 进行中/)
  assert.match(html, /第 1 轮/)
  assert.match(html, /第 2 轮/)
})
