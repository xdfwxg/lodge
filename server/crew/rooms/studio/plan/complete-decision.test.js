import assert from 'node:assert/strict'
import test from 'node:test'
import { decideComplete, decideFinish } from './complete-decision.js'

const room = overrides => ({
  id: 'room-1',
  goal: '交付',
  demo: false,
  stages: [{ title: '实现', kind: 'deliverable', state: 'passed' }],
  workRound: {
    id: 'round-1',
    roomId: 'room-1',
    goal: '交付',
    stages: [{ title: '实现', kind: 'deliverable', state: 'passed', activatedAt: 100 }],
    decisions: [{ chosen: '走 A' }],
    constraints: ['不改正文'],
  },
  ...overrides,
})

const assignment = overrides => ({
  id: 'as-1',
  stageIndex: 0,
  reason: 'dispatch',
  sentAt: 1,
  ...overrides,
})

const capabilities = overrides => ({
  vcs: 'git',
  commit: true,
  ...overrides,
})

test('a round with an open handoff cannot complete, and the decision carries the block message', () => {
  const decision = decideComplete({
    room: room(),
    assignments: [assignment({ stageIndex: 1, closedAt: null })],
    messages: [],
  })
  assert.equal(decision.action, 'blocked')
  assert.match(decision.messages[0].text, /还有交接没有收口/)
})

test('summary and passed-stage handoffs are closed before the final decision', () => {
  const decision = decideComplete({
    room: room(),
    assignments: [
      assignment({ id: 'summary', reason: 'summary' }),
      assignment({ id: 'passed', stageIndex: 0 }),
      assignment({ id: 'open', stageIndex: 1 }),
    ],
    messages: [],
  })
  assert.equal(decision.action, 'blocked')
  assert.deepEqual(decision.closeAssignments.map(item => item.id), ['summary', 'passed'])
  assert.match(decision.messages[0].text, /还有交接没有收口/)
})

test('a clean round returns the conclusion and delivered files, without touching a store', () => {
  const decision = decideComplete({
    room: room(),
    assignments: [assignment({ submittedAt: 2, closedAt: 3 })],
    messages: [{
      kind: 'evidence',
      ts: 200,
      meta: { artifacts: [{ path: 'out/a.png' }], changedFiles: ['src/a.js'] },
    }],
    capabilities: capabilities(),
    roomRoot: '/work',
    completedAt: 999,
  })
  assert.equal(decision.action, 'finish')
  assert.equal(decision.conclusion.text, '已交付：交付')
  assert.deepEqual(decision.delivered, ['out/a.png', '/work/src/a.js'])
  assert.equal(decision.persistence, 'commit')
  assert.equal(decision.completedAt, 999)
})

test('an already concluded round carries no second conclusion message', () => {
  const decision = decideComplete({
    room: room(),
    assignments: [],
    messages: [{ kind: 'conclusion', ts: 200, meta: { roundId: 'round-1' } }],
    capabilities: capabilities(),
    roomRoot: '/work',
    completedAt: 999,
  })
  assert.equal(decision.action, 'finish')
  assert.equal(decision.conclusion, null)
})

test('demo rounds return messages and events, not a persist command', () => {
  const decision = decideComplete({ room: room({ demo: true }), assignments: [], messages: [] })
  assert.equal(decision.action, 'demo')
  assert.equal(decision.conclusion.text, '已交付：交付')
  assert.equal(decision.events[0].type, 'room.conclusion')
})

test('the finish decision turns a persist result into events, messages and a completion patch', () => {
  const decision = decideComplete({
    room: room(),
    assignments: [],
    messages: [],
    capabilities: capabilities(),
    roomRoot: '/work',
    completedAt: 999,
  })
  const failed = decideFinish({ decision, capabilities: capabilities(), committed: false })
  assert.deepEqual(failed.events, [{ type: 'room.commit', payload: { status: 'failed', vcs: 'git' } }])
  assert.match(failed.messages[0].text, /版本没能保存/)
  assert.equal(failed.completion.completedCommit, null)

  const passed = decideFinish({ decision, capabilities: capabilities(), committed: true, commitHash: 'abc' })
  assert.deepEqual(passed.events, [{ type: 'room.commit', payload: { status: 'done', vcs: 'git' } }])
  assert.equal(passed.messages.length, 0)
  assert.equal(passed.completion.completedCommit, 'abc')
  assert.deepEqual(passed.completion.decisions, ['走 A'])
  assert.equal(passed.finish.idempotencyKey, 'round-complete:round-1')
})
