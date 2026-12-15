import assert from 'node:assert/strict'
import test from 'node:test'
import { decideStageDispatch } from './dispatch-decision.js'

const stage = overrides => ({
  title: '实现',
  kind: 'deliverable',
  assignees: ['w1', 'w2'],
  ...overrides,
})

const room = overrides => ({
  id: 'room-1',
  goal: '做成',
  orchestration: 'pipeline',
  stages: [stage()],
  ...overrides,
})

const call = overrides => decideStageDispatch({
  room: room(),
  stage: stage(),
  index: 0,
  workers: ['w1', 'w2'],
  ...overrides,
})

test('a stage without workers starts nothing', () => {
  assert.deepEqual(call({ workers: [] }), { action: 'no-workers' })
})

test('pipeline dispatches one worker and keeps its note', () => {
  const decision = call({ stage: stage({ assignees: ['w1', 'w2'] }) })
  assert.equal(decision.action, 'start')
  assert.deepEqual(decision.assignees, ['w1'])
  assert.equal(decision.parallel, false)
  assert.equal(decision.targets[0].memberId, 'w1')
  assert.match(decision.note, /流水线一次只派一个执行官/)
})

test('parallel packages map one worker per package', () => {
  const packages = [
    { files: ['a.js'], clauseIds: ['c1'] },
    { files: ['b.js'], clauseIds: ['c2'] },
  ]
  const decision = call({
    room: room({ orchestration: 'parallel' }),
    stage: stage({ packages }),
    workspaceCaps: { merge: true },
  })
  assert.equal(decision.action, 'start')
  assert.deepEqual(decision.assignees, ['w1', 'w2'])
  assert.equal(decision.parallel, true)
  assert.deepEqual(decision.targets.map(item => item.workPackage.files), [['a.js'], ['b.js']])
  assert.deepEqual(decision.targets.map(item => item.clauseIds), [['c1'], ['c2']])
})

test('a workspace that cannot merge falls back to the first worker', () => {
  const decision = call({
    room: room({ orchestration: 'parallel' }),
    stage: stage({ packages: [{ files: ['a.js'] }, { files: ['b.js'] }] }),
    workspaceCaps: { merge: false },
  })
  assert.deepEqual(decision.assignees, ['w1'])
  assert.equal(decision.parallel, false)
  assert.deepEqual(decision.mergeFallback, { requested: 2, kept: 'w1' })
})

test('retrying one branch revives its cancelled siblings, and only then', () => {
  const revived = call({
    room: room({ orchestration: 'parallel' }),
    stage: stage({ packages: [{ files: ['a.js'] }, { files: ['b.js'] }] }),
    workspaceCaps: { merge: true },
    only: ['w1'],
    cancelledMemberIds: ['w2'],
  })
  assert.deepEqual(revived.assignees, ['w1', 'w2'])

  const single = call({
    room: room({ orchestration: 'parallel' }),
    stage: stage({ packages: [{ files: ['a.js'] }, { files: ['b.js'] }] }),
    workspaceCaps: { merge: true },
    only: ['w1'],
  })
  assert.deepEqual(single.assignees, ['w1'])

  const none = call({ only: ['someone-else'] })
  assert.deepEqual(none, { action: 'no-assignees' })
})

test('read-only comes through unchanged for the caller to use in prompts', () => {
  assert.equal(call({ readOnly: true }).readOnly, true)
})

test('explicit package executors choose the worker, even without stage assignees', () => {
  const packages = [
    { files: ['a.js'], clauseIds: ['c1'], executor: 'w2' },
    { files: ['b.js'], clauseIds: ['c2'], executor: 'w1' },
  ]
  const decision = call({
    room: room({ orchestration: 'parallel' }),
    stage: stage({ packages, assignees: undefined }),
    workspaceCaps: { merge: true },
  })
  assert.deepEqual(decision.assignees, ['w2', 'w1'])
  assert.deepEqual(decision.targets.map(item => item.memberId), ['w2', 'w1'])
  assert.deepEqual(decision.targets.map(item => item.workPackage.files), [['a.js'], ['b.js']])
  assert.deepEqual(decision.targets.map(item => item.clauseIds), [['c1'], ['c2']])
})

test('pipeline follows the executor named on the package', () => {
  const decision = call({
    stage: stage({
      packages: [{ files: ['a.js'], clauseIds: ['c1'], executor: 'w2' }],
      assignees: undefined,
    }),
  })
  assert.deepEqual(decision.assignees, ['w2'])
  assert.equal(decision.targets[0].memberId, 'w2')
})
