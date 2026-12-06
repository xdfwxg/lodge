import assert from 'node:assert/strict'
import test from 'node:test'
import { continuationOf, createRoundActions } from './round.js'

const delivered = {
  id: 'round-1',
  status: 'completed',
  goal: '把导出按钮做成可选格式',
  goalId: 'goal-1',
}

test('a bare 继续 after delivery continues the same goal', () => {
  assert.deepEqual(continuationOf({ text: '继续', lastRound: delivered }), {
    goal: '把导出按钮做成可选格式',
    goalId: 'goal-1',
  })
  assert.deepEqual(continuationOf({ text: '接着做。', lastRound: delivered }), {
    goal: '把导出按钮做成可选格式',
    goalId: 'goal-1',
  })
  assert.deepEqual(continuationOf({ text: 'Continue!', lastRound: delivered }), {
    goal: '把导出按钮做成可选格式',
    goalId: 'goal-1',
  })
})

test('a new instruction stays a new task', () => {
  assert.equal(continuationOf({ text: '继续，把测试补上', lastRound: delivered }), null)
  assert.equal(continuationOf({ text: '再加一个导出格式', lastRound: delivered }), null)
})

test('only a delivered round can be continued', () => {
  assert.equal(continuationOf({ text: '继续', lastRound: { ...delivered, status: 'failed' } }), null)
  assert.equal(continuationOf({ text: '继续', lastRound: { ...delivered, status: 'stopped' } }), null)
  assert.equal(continuationOf({ text: '继续', lastRound: null }), null)
})

const actionRoom = {
  id: 'room-1',
  kind: 'room',
  roomType: 'studio',
  state: 'idle',
  activeRoundId: null,
  lastRoundId: 'round-1',
  members: [],
}

const runRounds = async text => {
  let captured = null
  const actions = createRoundActions({
    store: { readRoom: () => actionRoom, readWorkRound: () => delivered },
    readRoom: () => actionRoom,
    live: {},
    emit: () => {},
    roomFiles: {},
    startRound: async input => {
      captured = input
      return { ok: true, body: { room: actionRoom } }
    },
  })
  const result = await actions.rounds({ room: actionRoom, readBody: async () => ({ text }) })
  return { result, captured }
}

test('the rounds action starts a bare 继续 under the same goal', async () => {
  const { result, captured } = await runRounds('继续')
  assert.equal(result.ok, true)
  assert.equal(captured.body.goal, delivered.goal)
  assert.equal(captured.body.goalId, 'goal-1')
  assert.equal(captured.startMessage.text, '继续')
})

test('the rounds action keeps a new instruction as a new goal', async () => {
  const { captured } = await runRounds('再加一个导出格式')
  assert.equal(captured.body.goal, '再加一个导出格式')
  assert.equal(captured.body.goalId, undefined)
})

test('a round without a goal or goal id is not continued', () => {
  assert.equal(continuationOf({ text: '继续', lastRound: { ...delivered, goal: '' } }), null)
  assert.deepEqual(continuationOf({ text: '继续', lastRound: { ...delivered, goalId: null } }), {
    goal: '把导出按钮做成可选格式',
    goalId: null,
  })
})
