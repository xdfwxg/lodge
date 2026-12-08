import assert from 'node:assert/strict'
import test from 'node:test'
import { decideResume } from './resume-decision.js'

const room = overrides => ({
  id: 'room-1',
  live: true,
  state: 'active',
  busyMembers: [],
  stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
  workRound: { id: 'round-1', status: 'active' },
  ...overrides,
})

const assignment = overrides => ({
  id: 'a1',
  toMemberId: 'worker',
  fromMemberId: 'lead',
  reason: 'dispatch',
  brief: { prompt: '做这一步' },
  sentAt: 1,
  ...overrides,
})

test('a room that is not live or has no workers resumes nothing', () => {
  assert.equal(decideResume({ room: room({ live: false }), workers: ['worker'], stageIndex: 0 }).action, 'none')
  assert.equal(decideResume({ room: room(), workers: [], stageIndex: 0 }).action, 'none')
})

test('all stages passed and an open round asks for completion', () => {
  assert.equal(decideResume({
    room: room({ stages: [{ title: '实现', kind: 'deliverable', state: 'passed' }] }),
    workers: ['worker'],
    stageIndex: -1,
  }).action, 'complete')
})

test('missing handoffs resume only the members that have not reported', () => {
  const decision = decideResume({
    room: room(),
    workers: ['worker'],
    messages: [{ kind: 'activity', authorId: 'worker', ts: 2 }],
    evidence: [],
    dispatch: { stage: 0, workers: ['worker'], failed: [] },
    openAssignments: [assignment()],
    stageIndex: 0,
    stage: { kind: 'deliverable' },
  })
  assert.equal(decision.action, 'assignments')
  assert.equal(decision.items[0].memberId, 'worker')
  assert.equal(decision.items[0].acted, true)
  assert.equal(decision.items[0].prompt, '做这一步')
})

test('reported workers go to integration; a result without review asks for review', () => {
  const integrated = decideResume({
    room: room(),
    workers: ['worker'],
    evidence: [{ meta: { kind: 'turn', turnId: 't1' }, authorId: 'worker' }],
    dispatch: { stage: 0, workers: ['worker'], failed: [] },
    openAssignments: [],
    stageIndex: 0,
    stage: { kind: 'deliverable' },
  })
  assert.equal(integrated.action, 'integrate')
  assert.deepEqual(integrated.workers, ['worker'])
  assert.equal(integrated.turnId, 't1')

  const review = decideResume({
    room: room(),
    workers: ['worker'],
    evidence: [{ meta: { kind: 'result' }, authorId: 'system' }],
    dispatch: null,
    openAssignments: [],
    reviewOutcome: { state: 'pending' },
    stageIndex: 0,
    stage: { kind: 'deliverable' },
  })
  assert.equal(review.action, 'review')
})

test('a turn without a result asks for result capture; nothing at all starts the stage', () => {
  const capture = decideResume({
    room: room(),
    workers: ['worker'],
    evidence: [{
      meta: {
        kind: 'turn',
        turnId: 't1',
        workItemId: 'as-1',
        grant: { work: 'read-write' },
        proofSubmission: { kind: 'command', entry: 'npm test' },
      },
      text: '完成',
      authorId: 'worker',
    }],
    dispatch: null,
    openAssignments: [],
    stageIndex: 0,
    stage: { kind: 'deliverable' },
  })
  // 续接时把捕获回合的身份、交接、边界和证明原样交给结果入口。
  assert.deepEqual(capture, {
    action: 'mark-result',
    turnId: 't1',
    text: '完成',
    memberId: 'worker',
    grant: { work: 'read-write' },
    assignmentId: 'as-1',
    submission: { kind: 'command', entry: 'npm test' },
  })
  assert.equal(decideResume({
    room: room(),
    workers: ['worker'],
    evidence: [],
    dispatch: null,
    openAssignments: [],
    stageIndex: 0,
    stage: { kind: 'deliverable' },
  }).action, 'start-stage')
})
