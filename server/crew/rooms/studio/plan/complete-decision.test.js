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
  assert.equal(passed.finish.idempotencyKey, 'round-complete:round-1:e0')
})

test('a reopened round completes on a new idempotency key, not the old delivery replay', () => {
  const decision = decideComplete({
    room: room({
      workRound: { ...room().workRound, sessionEpoch: 2, status: 'active' },
    }),
    assignments: [],
    messages: [],
    capabilities: capabilities(),
    roomRoot: '/work',
    completedAt: 999,
  })
  const finish = decideFinish({ decision, capabilities: capabilities(), committed: true })
  assert.equal(finish.finish.idempotencyKey, 'round-complete:round-1:e2')
})

test('a contract clause without a passing verdict blocks completion and names the gap in plain words', () => {
  const decision = decideComplete({
    room: room({
      stages: [{ title: '实现', kind: 'deliverable', state: 'passed', clauseIds: ['c1'] }],
      plan: { contract: { revision: 1, outcomes: [{ id: 'c1', statement: '导出按钮可用' }] } },
    }),
    assignments: [assignment({ id: 'summary', reason: 'summary' })],
    messages: [],
    capabilities: capabilities(),
    roomRoot: '/work',
  })
  assert.equal(decision.action, 'blocked')
  assert.deepEqual(decision.closeAssignments, [], '没交付就不收口交接')
  assert.match(decision.messages[0].text, /这一轮还不能交付：合同要求「导出按钮可用」还没有通过检查/)
  assert.doesNotMatch(decision.messages[0].text, /契约|判定|c1/)
})

test('a contract requirement that no stage owns blocks completion and says so', () => {
  const decision = decideComplete({
    room: room({
      stages: [{ title: '实现', kind: 'deliverable', state: 'passed', clauseIds: [] }],
      plan: { contract: { revision: 1, outcomes: [{ id: 'c1', statement: '导出按钮可用' }] } },
    }),
    assignments: [],
    messages: [],
    capabilities: capabilities(),
    roomRoot: '/work',
  })
  assert.equal(decision.action, 'blocked')
  assert.match(decision.messages[0].text, /合同要求「导出按钮可用」还没有安排到任何一步/)
})

test('a pass from before the last rework does not unlock completion', () => {
  const decision = decideComplete({
    room: room({
      stages: [{ title: '实现', kind: 'deliverable', state: 'passed', clauseIds: ['c1'] }],
      plan: { contract: { revision: 1, outcomes: [{ id: 'c1', statement: '导出按钮可用' }] } },
    }),
    assignments: [],
    messages: [
      { kind: 'verdict', seq: 1, meta: { stage: 0, pass: true } },
      { kind: 'rework', seq: 2, meta: { stage: 0 } },
    ],
    capabilities: capabilities(),
    roomRoot: '/work',
  })
  assert.equal(decision.action, 'blocked')
  assert.match(decision.messages[0].text, /还没有通过检查/)
})

test('a pass bound to an older result does not unlock completion', () => {
  const decision = decideComplete({
    room: room({
      stages: [{ title: '实现', kind: 'deliverable', state: 'passed', clauseIds: ['c1'] }],
      plan: { contract: { revision: 1, outcomes: [{ id: 'c1', statement: '导出按钮可用' }] } },
    }),
    assignments: [],
    messages: [
      { id: 'e1', kind: 'evidence', seq: 1, meta: { stage: 0, kind: 'result' } },
      { id: 'e2', kind: 'evidence', seq: 2, meta: { stage: 0, kind: 'result' } },
      { id: 'v1', kind: 'verdict', seq: 3, meta: { stage: 0, pass: true, evidenceId: 'e1' } },
    ],
    capabilities: capabilities(),
    roomRoot: '/work',
  })
  assert.equal(decision.action, 'blocked')
  assert.match(decision.messages[0].text, /还没有通过检查/)
})

test('a human release after a rejection unlocks completion', () => {
  const decision = decideComplete({
    room: room({
      stages: [{ title: '实现', kind: 'deliverable', state: 'passed', clauseIds: ['c1'] }],
      plan: { contract: { revision: 1, outcomes: [{ id: 'c1', statement: '导出按钮可用' }] } },
    }),
    assignments: [],
    messages: [
      { id: 'e1', kind: 'evidence', seq: 1, meta: { stage: 0, kind: 'result' } },
      { id: 'v1', kind: 'verdict', seq: 2, meta: { stage: 0, pass: false, evidenceId: 'e1' } },
      { kind: 'system', seq: 3, meta: { kind: 'human_release', stage: 0 } },
    ],
    capabilities: capabilities(),
    roomRoot: '/work',
  })
  assert.equal(decision.action, 'finish')
})

test('a passing verdict for the owning stage unlocks completion', () => {
  const decision = decideComplete({
    room: room({
      stages: [{ title: '实现', kind: 'deliverable', state: 'passed', clauseIds: ['c1'] }],
      plan: { contract: { revision: 1, outcomes: [{ id: 'c1', statement: '导出按钮可用' }] } },
    }),
    assignments: [],
    messages: [{ kind: 'verdict', meta: { stage: 0, pass: true } }],
    capabilities: capabilities(),
    roomRoot: '/work',
  })
  assert.equal(decision.action, 'finish')
})

test('a pass verdict does not override a clause the ledger rejected', () => {
  const decision = decideComplete({
    room: room({
      stages: [{ title: '实现', kind: 'deliverable', state: 'passed', clauseIds: ['c1'] }],
      plan: {
        contract: {
          revision: 1,
          outcomes: [{ id: 'c1', statement: '导出按钮可用', acceptance: { kind: 'judgment', why: '人看' } }],
        },
      },
      members: [{ id: 'verifier', name: '验收员', roleKind: 'verifier' }],
    }),
    assignments: [],
    messages: [
      { id: 'e1', kind: 'evidence', seq: 1, meta: { stage: 0, kind: 'result', contractRevision: 1 } },
      {
        id: 'v1',
        kind: 'verdict',
        authorId: 'verifier',
        seq: 2,
        meta: {
          stage: 0,
          pass: true,
          evidenceId: 'e1',
          judgment: { decision: 'pass', judgments: [{ clauseId: 'c1', decision: 'fail', evidence: '不行' }] },
        },
      },
    ],
    capabilities: capabilities(),
    roomRoot: '/work',
  })
  assert.equal(decision.action, 'blocked')
  assert.match(decision.messages[0].text, /要求「导出按钮可用」还没有通过检查/)
})

test('a semantic requirement the verifier never judged blocks completion and says so', () => {
  // 验收员判通过，却有一条只能人判断的要求没写进 judgments、也没被覆盖表盯住：
  // 账本里它还是 open，收口不能把它当成过了。
  const decision = decideComplete({
    room: room({
      stages: [{ title: '实现', kind: 'deliverable', state: 'passed', clauseIds: ['c1'] }],
      plan: {
        contract: {
          revision: 1,
          outcomes: [{ id: 'c1', statement: '错误提示看得懂', acceptance: { kind: 'judgment', why: '靠人读' } }],
        },
      },
      members: [{ id: 'verifier', name: '验收员', roleKind: 'verifier' }],
    }),
    assignments: [],
    messages: [
      { id: 'e1', kind: 'evidence', seq: 1, meta: { stage: 0, kind: 'result', contractRevision: 1 } },
      {
        id: 'v1',
        kind: 'verdict',
        authorId: 'verifier',
        seq: 2,
        meta: { stage: 0, pass: true, evidenceId: 'e1', contractRevision: 1, judgment: { decision: 'pass', coverage: [], judgments: [] } },
      },
    ],
    capabilities: capabilities(),
    roomRoot: '/work',
  })
  assert.equal(decision.action, 'blocked')
  assert.match(decision.messages[0].text, /要求「错误提示看得懂」还没有验收结论/)
})

test('a delivery with receipts cannot finish while a machine requirement has no bound check', () => {
  const roomOf = () => room({
    stages: [{ title: '实现', kind: 'deliverable', state: 'passed', clauseIds: ['c1', 'c2'] }],
    plan: {
      contract: {
        revision: 1,
        outcomes: [
          { id: 'c1', statement: '能跑', acceptance: { kind: 'evidence' } },
          { id: 'c2', statement: '输出对', acceptance: { kind: 'evidence' } },
        ],
      },
    },
  })
  const messages = [
    { id: 'e1', kind: 'evidence', seq: 1, meta: { stage: 0, kind: 'result', contractRevision: 1 } },
    { id: 'v1', kind: 'verdict', authorId: 'verifier', seq: 2, meta: { stage: 0, pass: true, evidenceId: 'e1' } },
  ]
  const bound = [{ type: 'check.receipt', payload: { id: 'cr1', deliveryId: 'e1', clauseIds: ['c1'], status: 'passed', vacuous: false, mutationStatus: 'killed' } }]
  const blocked = decideComplete({
    room: roomOf(),
    assignments: [],
    messages,
    events: bound,
    capabilities: capabilities(),
    roomRoot: '/work',
  })
  assert.equal(blocked.action, 'blocked')
  assert.match(blocked.messages[0].text, /要求「输出对」的检查还没有绑住这次改动/)

  const covered = decideComplete({
    room: roomOf(),
    assignments: [],
    messages,
    events: [...bound, { type: 'check.receipt', payload: { id: 'cr2', deliveryId: 'e1', clauseIds: ['c2'], status: 'passed', vacuous: false, mutationStatus: 'killed' } }],
    capabilities: capabilities(),
    roomRoot: '/work',
  })
  assert.equal(covered.action, 'finish')
})

test('a human release still finishes even when a machine receipt is red', () => {
  const decision = decideComplete({
    room: room({
      stages: [{ title: '实现', kind: 'deliverable', state: 'passed', clauseIds: ['c1'] }],
      plan: { contract: { revision: 1, outcomes: [{ id: 'c1', statement: '能跑', acceptance: { kind: 'evidence' } }] } },
    }),
    assignments: [],
    messages: [
      { id: 'e1', kind: 'evidence', seq: 1, meta: { stage: 0, kind: 'result', contractRevision: 1 } },
      { id: 'v1', kind: 'verdict', authorId: 'verifier', seq: 2, meta: { stage: 0, pass: false, evidenceId: 'e1' } },
      { kind: 'system', seq: 3, meta: { kind: 'human_release', stage: 0 } },
    ],
    events: [{ type: 'check.receipt', payload: { id: 'cr1', deliveryId: 'e1', clauseIds: ['c1'], status: 'failed', vacuous: false, mutationStatus: 'unknown' } }],
    capabilities: capabilities(),
    roomRoot: '/work',
  })
  assert.equal(decision.action, 'finish')
})
