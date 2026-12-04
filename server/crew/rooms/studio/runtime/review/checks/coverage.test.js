import assert from 'node:assert/strict'
import test from 'node:test'
import { coverageCheck } from './coverage.js'

const room = {
  id: 'room-1',
  members: [{ id: 'verifier', name: '验收员', roleKind: 'verifier' }],
  stages: [{ title: 'impl', kind: 'deliverable', state: 'active', clauseIds: ['c1', 'c2'] }],
  plan: {
    contract: {
      outcomes: [
        { id: 'c1', statement: '有清单', acceptance: { kind: 'evidence' } },
        { id: 'c2', statement: '读起来像人话', acceptance: { kind: 'judgment', why: '语义判断' } },
      ],
    },
  },
}

const pending = acceptance => ({ stage: 0, verifier: 'verifier', acceptance })

test('a clause the platform already passed and bound is not demanded again', () => {
  // c1 平台跑绿且绑住这次改动；只有 c2 要验收员亲手给证据。
  const hit = coverageCheck({
    pending: pending([{ id: 'c1', status: 'passed', vacuous: false, mutation: 'killed' }]),
    judgment: {
      decision: 'pass',
      coverage: [{ clauseId: 'c2', item: '读起来像人话', evidence: '读了 README 的文案段' }],
    },
    room,
    memberId: 'verifier',
  })
  assert.equal(hit, null)
})

test('a clause that still needs the verifier is a coverage gap', () => {
  const hit = coverageCheck({
    pending: pending([{ id: 'c1', status: 'passed', vacuous: false, mutation: 'killed' }]),
    judgment: {
      decision: 'pass',
      coverage: [{ item: '另一件事', evidence: '无关' }],
    },
    room,
    memberId: 'verifier',
  })
  assert.equal(hit.flag, 'coverageNudged')
  // 催问只列真正缺的那条，不把平台已经证明过的 c1 塞回去。
  assert.match(hit.nudge, /c2/)
  assert.doesNotMatch(hit.nudge, /有清单/)
})
