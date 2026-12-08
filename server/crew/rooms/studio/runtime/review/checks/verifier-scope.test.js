import assert from 'node:assert/strict'
import test from 'node:test'
import { verifierScopeCheck } from './verifier-scope.js'

const room = {
  plan: {
    contract: {
      outcomes: [
        { id: 'c1', statement: '命令通过', observable: '退出码 0', acceptance: { kind: 'evidence', example: { input: 'a b', expect: 'a-b' } } },
        { id: 'c2', statement: '语气自然', observable: '读起来像人', acceptance: { kind: 'judgment', why: '读一遍' } },
      ],
    },
  },
  stages: [{ clauseIds: ['c1', 'c2'] }],
}
const green = [{ id: 'c1', status: 'passed', command: 'npm test' }]
const pending = over => ({ stage: 0, acceptance: green, ...over })
const judgment = over => ({ decision: 'pass', coverage: [{ clauseId: 'c1', item: '命令通过', evidence: '平台检查通过' }], ...over })

test('a PASS must judge every judgment outcome, one by one', () => {
  const hit = verifierScopeCheck({ pending: pending(), room, judgment: judgment() })
  assert.equal(hit.flag, 'judgmentsNudged')
  assert.match(hit.nudge, /语气自然/)
})

test('a PASS with all judgment outcomes passed is in scope', () => {
  const hit = verifierScopeCheck({
    pending: pending(),
    room,
    judgment: judgment({
      judgments: [
        { clauseId: 'c1', decision: 'pass', evidence: '平台检查通过' },
        { clauseId: 'c2', decision: 'pass', evidence: '读了三条回复' },
      ],
    }),
  })
  assert.equal(hit, null)
})

test('a PASS with a coverage gap contradicts itself', () => {
  const hit = verifierScopeCheck({
    pending: pending(),
    room,
    judgment: judgment({ coverageGaps: [{ clauseId: 'c2', why: '没有检查盯语气' }] }),
  })
  assert.equal(hit.flag, 'scopeGapsNudged')
  assert.match(hit.nudge, /不能判通过/)
})

test('a rejection must land on the contract: a judgment, a gap, or a red platform check', () => {
  const bare = verifierScopeCheck({
    pending: pending(),
    room,
    judgment: judgment({ decision: 'reject', judgments: [] }),
  })
  assert.equal(bare.flag, 'scopeNudged')

  const onJudgment = verifierScopeCheck({
    pending: pending(),
    room,
    judgment: judgment({ decision: 'reject', judgments: [{ clauseId: 'c2', decision: 'fail', evidence: '读起来像机器' }] }),
  })
  assert.equal(onJudgment, null)

  const onGap = verifierScopeCheck({
    pending: pending(),
    room,
    judgment: judgment({ decision: 'reject', coverageGaps: [{ clauseId: 'c2', why: '没有检查盯语气' }] }),
  })
  assert.equal(onGap, null)

  // 验收员自己给的 finding/check 不是判据：契约里没这条，它是“契约漏了行为”，要写 coverageGaps。
  const onCheckedFinding = verifierScopeCheck({
    pending: pending(),
    room,
    judgment: judgment({
      decision: 'reject',
      findings: [{ title: '语气像机器', severity: 'blocker', check: 'node tone.mjs' }],
    }),
  })
  assert.equal(onCheckedFinding.flag, 'scopeNudged')

  const onRedCheck = verifierScopeCheck({
    pending: pending({ acceptance: [{ id: 'c1', status: 'failed', command: 'npm test' }] }),
    room,
    judgment: judgment({ decision: 'reject' }),
  })
  assert.equal(onRedCheck, null)
})

test('a room without acceptance keeps the old review rules', () => {
  const old = {
    plan: { contract: { outcomes: [{ id: 'c1', statement: '能跑', observable: '退出 0' }] } },
    stages: [{ clauseIds: ['c1'] }],
  }
  const hit = verifierScopeCheck({ pending: { stage: 0, acceptance: [] }, room: old, judgment: judgment({ decision: 'reject' }) })
  assert.equal(hit, null)
})

test('a PASS does not need judgments for human visual clauses', () => {
  const visualRoom = {
    plan: {
      contract: {
        outcomes: [
          { id: 'c1', statement: '画面好看', observable: '看图', acceptance: { kind: 'judgment', visual: true, why: '人看' } },
          { id: 'c2', statement: '文件存在', observable: '检查', acceptance: { kind: 'evidence', visual: false } },
        ],
      },
    },
    stages: [{ clauseIds: ['c1', 'c2'] }],
  }
  const hit = verifierScopeCheck({
    pending: { stage: 0, acceptance: [{ id: 'c2', status: 'passed', command: 'test -f out' }] },
    room: visualRoom,
    judgment: { decision: 'pass', coverage: [], judgments: [] },
  })
  assert.equal(hit, null)
})

test('an evidence outcome with examples is covered, not judged', () => {
  const exampleRoom = {
    plan: {
      contract: {
        outcomes: [
          { id: 'c1', statement: '命令通过', observable: '退出 0', acceptance: { kind: 'evidence', visual: false, examples: [{ input: 'npm test', expect: 'ok' }] } },
          { id: 'c2', statement: '语气自然', observable: '读一遍', acceptance: { kind: 'judgment', visual: false, why: '读' } },
        ],
      },
    },
    stages: [{ clauseIds: ['c1', 'c2'] }],
  }
  const hit = verifierScopeCheck({
    pending: { stage: 0, acceptance: [{ id: 'c1', status: 'passed', command: 'npm test' }] },
    room: exampleRoom,
    judgment: {
      decision: 'pass',
      coverage: [{ clauseId: 'c1', item: '命令通过', evidence: 'npm test 输出 ok' }],
      judgments: [{ clauseId: 'c2', decision: 'pass', evidence: '读了三句' }],
    },
  })
  assert.equal(hit, null)
})
