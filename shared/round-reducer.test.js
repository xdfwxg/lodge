import assert from 'node:assert/strict'
import test from 'node:test'
import { reduceRound } from './round-reducer.js'

const wait = (overrides = {}) => ({
  key: 'review:1:verifier',
  kind: 'review',
  owner: 'verifier',
  stage: 1,
  expectedEvent: 'review.verdict',
  since: 1000,
  deadline: 2000,
  ...overrides,
})

test('opening a wait adds it, and the same key replaces instead of duplicating', () => {
  const first = reduceRound({}, { type: 'wait.opened', payload: wait() })
  assert.equal(first.waits.length, 1)
  const second = reduceRound(first, { type: 'wait.opened', payload: wait({ since: 3000 }) })
  assert.equal(second.waits.length, 1)
  assert.equal(second.waits[0].since, 3000)
  assert.equal(first.waits[0].since, 1000, 'the reducer never mutates its input')
})

test('closing by key removes exactly that wait', () => {
  const state = { waits: [wait(), wait({ key: 'dispatch:1:worker', kind: 'dispatch', owner: 'worker' })] }
  const next = reduceRound(state, { type: 'wait.closed', payload: { key: 'review:1:verifier' } })
  assert.deepEqual(next.waits.map(item => item.key), ['dispatch:1:worker'])
})

test('closing by kind and stage removes the whole family', () => {
  const state = { waits: [wait(), wait({ key: 'review:2:verifier', stage: 2 }), wait({ key: 'dispatch:1:worker', kind: 'dispatch' })] }
  const next = reduceRound(state, { type: 'wait.closed', payload: { kind: 'review', stage: 1 } })
  assert.deepEqual(next.waits.map(item => item.stage), [2, 1])
  assert.equal(next.waits[1].kind, 'dispatch')
})

test('an overdue event marks only the named wait', () => {
  const state = { waits: [wait(), wait({ key: 'other' })] }
  const next = reduceRound(state, { type: 'wait.overdue', payload: { key: 'review:1:verifier', at: 5000 } })
  assert.equal(next.waits[0].expiredAt, 5000)
  assert.equal(next.waits[0].since, 1000, 'the wait itself is kept')
  assert.equal(next.waits[1].expiredAt, undefined)
})

test('an event from a domain that has not moved yet leaves the state untouched', () => {
  const state = { stage: 1, waits: [wait()] }
  assert.equal(reduceRound(state, { type: 'work.submitted', payload: {} }), state)
})

test('a semantic change set applies field from → to, and removals delete', () => {
  const state = { planRejections: 1, mergeConflict: { paths: ['a'] } }
  const next = reduceRound(state, {
    type: 'plan.applied',
    payload: {
      changes: [
        { field: 'planRejections', from: 1, to: 2 },
        { field: 'mergeConflict', removed: true },
      ],
    },
  })
  assert.equal(next.planRejections, 2)
  assert.equal('mergeConflict' in next, false)
})

test('a stage change set applies each stage state transition', () => {
  const state = { stages: [{ title: '实现', state: 'active' }, { title: '验收', state: 'pending' }] }
  const next = reduceRound(state, {
    type: 'stage.applied',
    payload: { stages: [{ stage: 0, from: 'active', to: 'passed' }], changes: [] },
  })
  assert.equal(next.stages[0].state, 'passed')
  assert.equal(next.stages[1].state, 'pending')
  assert.equal(state.stages[0].state, 'active', 'the reducer never mutates its input')
})

test('a stage transition whose from does not match the current state is rejected', () => {
  assert.throws(() => reduceRound(
    { stages: [{ state: 'passed' }] },
    { type: 'stage.applied', payload: { stages: [{ stage: 0, from: 'active', to: 'passed' }] } },
  ), /阶段状态已经变了/)
})

test('a stage target outside the transition table is rejected', () => {
  assert.throws(() => reduceRound(
    { stages: [{ state: 'active' }] },
    { type: 'stage.applied', payload: { stages: [{ stage: 0, from: 'active', to: 'blocked' }] } },
  ), /阶段转移不合法/)
})

test('strict replay rejects an unknown event type', () => {
  assert.throws(() => reduceRound({}, { type: 'nonsense.event' }, { strict: true }), /未登记的事件类型/)
  assert.deepEqual(reduceRound({}, { type: 'nonsense.event' }), {})
})

test('strict replay rejects a registered event whose reducer has not moved yet', () => {
  assert.throws(
    () => reduceRound({}, { type: 'plan.committed', payload: {} }, { strict: true }),
    /还没有 reducer/,
  )
  assert.deepEqual(reduceRound({}, { type: 'plan.committed', payload: {} }), {})
})

test('strict replay rejects an unknown event version', () => {
  assert.throws(
    () => reduceRound({}, { type: 'wait.opened', v: 9, payload: { key: 'k' } }, { strict: true }),
    /事件版本不认识/,
  )
})
