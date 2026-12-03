import assert from 'node:assert/strict'
import test from 'node:test'
import { historyForTurnOf } from './history-contract.js'
import { sessionContractOf } from './rooms/session-scope.js'

const studioRoom = {
  id: 'room-1',
  roomType: 'studio',
  repoPath: '/tmp/room-1',
  goal: '把导出做出来',
  constraints: ['只改导出'],
  stages: [{ title: '实现', state: 'active' }],
  plan: { done: ['导出按钮能用'] },
  workRound: { id: 'round-1', sessionEpoch: 2 },
  members: [{ id: 'worker', name: '执行官', role: 'worker' }],
}

test('a studio turn names its session, reset points and full transcript', () => {
  const before = JSON.stringify(studioRoom)
  const history = historyForTurnOf({
    room: studioRoom,
    memberId: 'worker',
    messages: [{ id: 'm1', seq: 7, kind: 'chat', authorId: 'you', text: '开始' }],
  })

  assert.equal(history.scope, 'studio:round-1:2')
  assert.deepEqual(history.resetsWhen, ['work-round', 'session-epoch'])
  assert.equal(history.transcript.path, '/tmp/room-1/.crew/rooms/room-1/transcript.jsonl')
  assert.equal(history.transcript.messageCount, 1)
  assert.equal(history.transcript.lastId, 'm1')
  assert.equal(history.transcript.lastSeq, 7)
  assert.match(history.brief, /房间目标：把导出做出来/)
  assert.match(history.brief, /导出按钮能用/)
  assert.equal(JSON.stringify(studioRoom), before, 'history contract 不能改房间')
})

test('the session resets when the work round or epoch changes', () => {
  assert.equal(sessionContractOf(studioRoom).scope, 'studio:round-1:2')
  assert.equal(sessionContractOf({
    ...studioRoom,
    workRound: { id: 'round-2', sessionEpoch: 0 },
  }).scope, 'studio:round-2:0')
  assert.equal(sessionContractOf({
    ...studioRoom,
    workRound: { id: 'round-1', sessionEpoch: 3 },
  }).scope, 'studio:round-1:3')
})

test('a chat turn uses the previous round conclusion and resets by round', () => {
  const room = {
    id: 'room-chat',
    roomType: 'chat',
    repoPath: '/tmp/room-chat',
    chat: { round: 3 },
    members: [],
  }
  const messages = [
    { id: 'm1', seq: 8, kind: 'chat', authorId: 'a', text: '先做最小版本' },
    {
      id: 'c1',
      seq: 9,
      kind: 'chat_conclusion',
      authorId: 'lodge',
      text: '上一轮',
      meta: { round: 2, handoffBrief: { consensus: ['先做最小版本'], disagreements: [], unknowns: [], constraints: [] } },
    },
  ]
  const history = historyForTurnOf({ room, messages })
  assert.equal(history.scope, 'chat:3')
  assert.deepEqual(history.resetsWhen, ['chat-round'])
  assert.match(history.brief, /先做最小版本/)
  assert.ok(history.recent.some(line => line.includes('先做最小版本')))
  assert.equal(history.transcript.lastId, 'c1')
})

test('a missing room still gives an empty history contract instead of throwing', () => {
  const history = historyForTurnOf({ room: null, messages: [] })
  assert.equal(history.scope, '')
  assert.deepEqual(history.resetsWhen, [])
  assert.equal(history.transcript.path, '')
  assert.equal(history.brief, '')
  assert.deepEqual(history.recent, [])
})

test('an unknown room type gets an empty projection, not a guessed one', () => {
  const history = historyForTurnOf({
    room: { id: 'room-other', roomType: 'other', repoPath: '/tmp/room-other', members: [] },
    messages: [{ id: 'm1', seq: 1, kind: 'chat', text: '不该被猜成聊天历史' }],
  })
  assert.equal(history.scope, '')
  assert.deepEqual(history.resetsWhen, [])
  assert.equal(history.brief, '')
  assert.deepEqual(history.recent, [])
})

test('a chat without a valid round uses the same round-1 fallback as the scheduler', () => {
  const room = {
    id: 'room-chat',
    roomType: 'chat',
    repoPath: '/tmp/room-chat',
    members: [],
  }
  const history = historyForTurnOf({
    room,
    messages: [{
      id: 'c1',
      seq: 1,
      kind: 'chat_conclusion',
      text: '当前轮结论',
      meta: { round: 1, handoffBrief: { consensus: ['当前轮'] } },
    }],
  })
  // 第 1 轮自己的结论不当作上一轮历史。
  assert.equal(history.brief, '')
})
