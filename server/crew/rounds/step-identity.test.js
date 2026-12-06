import assert from 'node:assert/strict'
import test from 'node:test'
import { stepKeyOf, withContractRevision, withStepIdentity } from './step-identity.js'

test('work stages get a round-scoped step id; spine stages do not', () => {
  const stages = withStepIdentity({
    goalId: 'goal-1',
    roundId: 'round-1',
    contractRevision: 2,
    stages: [
      { title: '目标对齐', kind: 'decision', spine: true },
      { title: '实现', kind: 'deliverable' },
      { title: '验收', kind: 'decision', spine: true },
    ],
  })
  assert.equal(stages[0].stepId, undefined)
  assert.equal(stages[1].stepId, stepKeyOf('goal-1', 'round-1', 0))
  assert.equal(stages[1].contractRevision, 2)
  assert.equal(stages[2].stepId, undefined)
})

test('a plan revision keeps the step id when the work stage matches', () => {
  const previous = [{ title: '实现', kind: 'deliverable', stepId: 'goal-1:step-0' }]
  const stages = withStepIdentity({
    goalId: 'goal-1',
    roundId: 'round-1',
    previousStages: previous,
    contractRevision: 3,
    stages: [{ title: '实现', kind: 'deliverable' }],
  })
  assert.equal(stages[0].stepId, 'goal-1:step-0')
  assert.equal(stages[0].contractRevision, 3)
})

test('a new work stage gets a new step id even when the old one is gone', () => {
  const previous = [{ title: '实现', kind: 'deliverable', stepId: 'goal-1:step-0' }]
  const stages = withStepIdentity({
    goalId: 'goal-1',
    roundId: 'round-2',
    previousStages: previous,
    contractRevision: 3,
    stages: [{ title: '补测试', kind: 'deliverable', clauseIds: ['c9'] }],
  })
  assert.notEqual(stages[0].stepId, 'goal-1:step-0')
  assert.match(stages[0].stepId, /^goal-1:round-2:step-/)
})

test('two rounds of the same goal never share a step id', () => {
  const first = withStepIdentity({
    goalId: 'goal-1',
    roundId: 'round-1',
    stages: [{ title: '实现', kind: 'deliverable' }],
  })
  const second = withStepIdentity({
    goalId: 'goal-1',
    roundId: 'round-2',
    stages: [{ title: '实现', kind: 'deliverable' }],
  })
  assert.notEqual(first[0].stepId, second[0].stepId)
})

test('a contract revision only moves the affected steps', () => {
  const stages = withContractRevision({
    stages: [
      { title: '对齐', kind: 'decision', contractRevision: 1 },
      { title: '实现', kind: 'deliverable', contractRevision: 1 },
      { title: '补测试', kind: 'deliverable', contractRevision: 1 },
    ],
    revision: 3,
    affectedStages: [1],
  })
  assert.equal(stages[0].contractRevision, 1)
  assert.equal(stages[1].contractRevision, 3)
  assert.equal(stages[2].contractRevision, 1)
})
