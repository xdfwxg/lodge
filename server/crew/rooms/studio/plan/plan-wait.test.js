import assert from 'node:assert/strict'
import test from 'node:test'
import { askPlanFix, askQuestion, clearPlanWait } from './plan-wait.js'

const fakeStore = (initial = {}) => {
  const view = { openQuestion: null, planBlock: null, lastPlanBlock: null, ...initial }
  const store = {
    updateRound: (_roomId, mutate) => {
      const change = mutate(view)
      return change === null ? null : { view, change }
    },
  }
  return { store, view }
}

test('a plan fix writes the question, the card and the same question event', () => {
  const { store, view } = fakeStore()
  const result = askPlanFix({
    store,
    roomId: 'room-1',
    text: '方案还没通过：告诉规划师怎么改。',
    plain: '交付物没写清楚',
    fix: 'planner',
    technical: 'missing deliverable',
  })
  assert.equal(view.openQuestion, '方案还没通过：告诉规划师怎么改。')
  assert.equal(view.planBlock.plain, '交付物没写清楚')
  assert.equal(view.planBlock.fix, 'planner')
  assert.equal(view.planBlock.repeated, undefined)
  assert.deepEqual(result.change.events.map(event => event.type), ['question.asked', 'plan.applied'])
})

test('the same reason coming back is marked, once the previous wait was cleared', () => {
  const { store, view } = fakeStore({ planBlock: { plain: '交付物没写清楚', fix: 'planner' } })
  clearPlanWait({ store, roomId: 'room-1' })
  askPlanFix({ store, roomId: 'room-1', text: '方案还没通过', plain: '交付物没写清楚' })
  assert.equal(view.planBlock.repeated, true)
})

test('a second question does not stack on the one already waiting', () => {
  const { store, view } = fakeStore({ openQuestion: '先回答这个' })
  assert.equal(askPlanFix({ store, roomId: 'room-1', text: '再问一个', plain: 'x' }), null)
  assert.equal(askQuestion({ store, roomId: 'room-1', text: '再问一个' }), null)
  assert.equal(view.openQuestion, '先回答这个')
})

test('a planner question and a budget stop carry their domain fields in the same write', () => {
  const { store, view } = fakeStore()
  askQuestion({
    store,
    roomId: 'room-1',
    text: '这一步已经退回三次了',
    mutate: (current, at) => { current.blocked = { stage: 0, reason: 'rework-budget', at } },
  })
  assert.equal(view.openQuestion, '这一步已经退回三次了')
  assert.equal(view.blocked.reason, 'rework-budget')
})

test('clearing keeps the previous card for the repeated check and drops the current one', () => {
  const { store, view } = fakeStore({
    openQuestion: '方案还没通过',
    planBlock: { plain: '交付物没写清楚', fix: 'planner' },
  })
  const result = clearPlanWait({ store, roomId: 'room-1' })
  assert.equal(view.openQuestion, null)
  assert.equal(view.planBlock, null)
  assert.deepEqual(view.lastPlanBlock, { plain: '交付物没写清楚', fix: 'planner' })
  assert.equal(result.change.events.some(event => event.type === 'question.asked'), false)
  // 上一次的卡要随轮次落库：它不在轮次字段里时，重启后“同一句再来”就再也认不出来。
  const patch = result.change.events.find(event => event.type === 'plan.applied')
  assert.ok(patch.payload.changes.some(change => change.field === 'lastPlanBlock'))
})

test('a question with no card still clears, and an empty wait is a no-op', () => {
  const { store, view } = fakeStore({ openQuestion: '规划师缺一个事实' })
  clearPlanWait({ store, roomId: 'room-1' })
  assert.equal(view.openQuestion, null)
  assert.equal(view.lastPlanBlock, null)
  assert.equal(clearPlanWait({ store, roomId: 'room-1' }), null)
})
