import assert from 'node:assert/strict'
import test from 'node:test'
import { deriveWorkObligations, nextDispatchObligation, nextObligationAttempt, openObligationOf } from './work-obligations.js'

const room = () => ({
  id: 'room-1',
  stages: [
    { title: '目标对齐', state: 'passed', spine: true },
    {
      title: '实现',
      state: 'pending',
      clauseIds: ['c1', 'c2'],
      assignees: ['worker-a', 'worker-b'],
      packages: [
        { title: '正文', files: ['src/a.js'], clauseIds: ['c1'] },
        { title: '测试', files: ['test/a.test.js'], clauseIds: ['c2'] },
      ],
    },
  ],
  members: [
    { id: 'lead', role: 'lead' },
    { id: 'worker-a', role: 'worker' },
    { id: 'worker-b', role: 'worker' },
    { id: 'verifier-1', role: 'verifier' },
  ],
  plan: { contract: { revision: 3 } },
  planRevision: 2,
})

test('one plan obligation, one execute per package, one verify per verifier', () => {
  const list = deriveWorkObligations({ room: room() })
  const plan = list.filter(item => item.kind === 'plan')
  const execute = list.filter(item => item.kind === 'execute')
  const verify = list.filter(item => item.kind === 'verify')
  assert.equal(plan.length, 1)
  assert.equal(plan[0].ownerMemberId, 'lead')
  assert.equal(plan[0].state, 'completed', '对齐由规划师提交收口')
  assert.equal(execute.length, 2)
  assert.deepEqual(execute.map(item => item.ownerMemberId), ['worker-a', 'worker-b'])
  assert.deepEqual(execute.map(item => item.semanticKey), ['execute:1:0:正文', 'execute:1:1:测试'])
  assert.equal(verify.length, 1)
  assert.equal(verify[0].ownerMemberId, 'verifier-1')
  assert.ok(list.every(item => item.contractRevision === 3 && item.planRevision === 2))
})

test('a stage without packages gets one execute obligation per assignee', () => {
  const value = room()
  delete value.stages[1].packages
  const execute = deriveWorkObligations({ room: value }).filter(item => item.kind === 'execute')
  assert.equal(execute.length, 2)
  assert.deepEqual(execute.map(item => item.scope.packageIndex), [0, 1])
})

test('a rework opens a new attempt linked to its parent, same semantic key', () => {
  const first = deriveWorkObligations({ room: room() }).find(item => item.kind === 'execute')
  const second = nextObligationAttempt(first, { reason: 'rework' })
  assert.equal(second.semanticKey, first.semanticKey)
  assert.equal(second.attempt, 2)
  assert.equal(second.parentObligationId, first.id)
  assert.equal(second.state, 'open')
  assert.notEqual(second.id, first.id)
})

test('dispatch finds the open obligation for this member and stage', () => {
  const list = deriveWorkObligations({ room: room() })
  const hit = openObligationOf({ obligations: list, kind: 'execute', stage: 1, ownerMemberId: 'worker-b' })
  assert.equal(hit.semanticKey, 'execute:1:1:测试')
  assert.equal(openObligationOf({ obligations: list, kind: 'execute', stage: 1, ownerMemberId: 'lead' }), null)
})

test('two open obligations for one member do not collide by owner alone', () => {
  const obligations = [
    { id: 'o-a', kind: 'execute', semanticKey: 'execute:1:0:正文', stage: 1, ownerMemberId: 'worker', state: 'open' },
    { id: 'o-b', kind: 'execute', semanticKey: 'execute:1:1:测试', stage: 1, ownerMemberId: 'worker', state: 'open' },
  ]
  assert.equal(openObligationOf({
    obligations,
    kind: 'execute',
    stage: 1,
    ownerMemberId: 'worker',
    semanticKey: 'execute:1:1:测试',
  }).id, 'o-b')
  // 没有语义键的老调用仍按成员/阶段找，保持原来的行为。
  assert.equal(openObligationOf({ obligations, kind: 'execute', stage: 1, ownerMemberId: 'worker' }).id, 'o-a')
})

test('a redispatch after rewind opens the next attempt linked to the previous one', () => {
  const existing = [
    { id: 'o-1', semanticKey: 'execute:1:实现', attempt: 1, state: 'rewound' },
    { id: 'o-2', semanticKey: 'execute:1:实现', attempt: 2, state: 'rewound' },
    { id: 'o-other', semanticKey: 'verify:1:v', attempt: 1, state: 'open' },
  ]
  const next = nextDispatchObligation({
    obligations: existing,
    kind: 'execute',
    semanticKey: 'execute:1:实现',
    stage: 1,
    ownerMemberId: 'worker',
    contractRevision: 3,
    planRevision: 2,
  })
  assert.equal(next.attempt, 3)
  assert.equal(next.parentObligationId, 'o-2')
  assert.equal(next.state, 'open')
  assert.notEqual(next.id, 'o-2')
})
