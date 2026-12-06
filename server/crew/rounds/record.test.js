import assert from 'node:assert/strict'
import test from 'node:test'
import { buildRound, buildRoundFromRoom, roundSummaryOf } from './record.js'

const room = { id: 'room-1', goal: '保存后刷新仍生效', name: '设置页保存' }

test('a new round gets its own goal id', () => {
  const first = buildRound({ room, goal: room.goal })
  const second = buildRound({ room, goal: room.goal })
  assert.match(first.goalId, /^goal-/)
  assert.notEqual(first.goalId, second.goalId)
})

test('a round keeps an explicitly passed goal id', () => {
  const round = buildRound({ room, goal: room.goal, goalId: 'goal-fixed' })
  assert.equal(round.goalId, 'goal-fixed')
})

test('a round built from a room also gets a goal id', () => {
  const round = buildRoundFromRoom({ room })
  assert.match(round.goalId, /^goal-/)
  assert.equal(roundSummaryOf(round).goalId, round.goalId)
})

test('work stages get a step id and contract revision at round build', () => {
  const round = buildRound({
    room,
    goal: room.goal,
    plan: { contract: { revision: 2 } },
    stages: [
      { title: '实现', kind: 'deliverable' },
      { title: '收尾', kind: 'decision', spine: true },
    ],
  })
  assert.equal(round.stages[0].stepId, `${round.goalId}:${round.id}:step-0`)
  assert.equal(round.stages[0].contractRevision, 2)
  assert.equal(round.stages[1].stepId, undefined)
  assert.equal(round.stages[1].contractRevision, undefined)
})
