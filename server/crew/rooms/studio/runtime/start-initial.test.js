import assert from 'node:assert/strict'
import test from 'node:test'
import { startInitialStage } from './start.js'

const planner = { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner' }
const worker = { id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' }

const roomOf = () => ({
  id: 'room-1',
  kind: 'room',
  roomType: 'studio',
  name: '继续目标',
  goal: '继续目标',
  state: 'active',
  live: false,
  members: [planner, worker],
  leadMemberId: 'planner',
  modeCapabilities: { stages: true },
  stages: [{ title: '实现', kind: 'deliverable', state: 'active', stepId: 'goal-1:round-2:step-0' }],
  workRound: {
    id: 'round-2',
    goalId: 'goal-1',
    goal: '继续目标',
    startedAt: Date.now(),
    plan: null,
    stages: [],
  },
})

const run = async ({ continued }) => {
  const room = roomOf()
  let searched = null
  let sentText = ''
  const store = {
    readRoom: () => room,
    readMessages: () => [],
    searchMessages: (roomId, query, options) => {
      searched = { roomId, query, options }
      return [{ id: 'm-old', ts: Date.now() - 1000, authorId: 'you', text: '上一轮交付了 hello.txt' }]
    },
    appendEvent: () => ({ id: 'event-1', seq: 1 }),
    appendMessage: () => ({}),
  }
  const live = {
    startStage: async () => {},
    sendToMember: async (_roomId, _memberId, text) => {
      sentText = text
      return { messageId: null }
    },
  }
  await startInitialStage({
    store,
    live,
    room,
    plan: null,
    align: false,
    workers: [worker],
    lead: planner,
    worker,
    roster: [planner, worker],
    goal: '继续目标',
    continued,
    engines: [],
  })
  return { searched, sentText }
}

test('a continuation round gives the executor the relevant prior history', async () => {
  const { searched, sentText } = await run({ continued: true })
  assert.equal(searched?.query, '继续目标')
  assert.match(sentText, /相关历史/)
})

test('a fresh round does not search old history', async () => {
  const { searched, sentText } = await run({ continued: false })
  assert.equal(searched, null)
  assert.doesNotMatch(sentText, /相关历史/)
})

test('a failed first dispatch leaves a visible setup stop instead of a silently idle room', async () => {
  const room = roomOf()
  room.workRound.plan = { stages: [] }
  room.workRound.status = 'active'
  const store = {
    readRoom: () => room,
    readMessages: () => [],
    appendMessage: () => ({}),
    appendEvent: () => ({ id: 'event-1', seq: 1 }),
    updateRound: (_roomId, mutate) => {
      const change = mutate(room.workRound)
      return change === null ? null : room
    },
  }
  await assert.rejects(startInitialStage({
    store,
    live: { startStage: async () => { throw new Error('base down') } },
    room,
    plan: { stages: [] },
    align: false,
    workers: [worker],
    lead: planner,
    worker,
    roster: [planner, worker],
    goal: '继续目标',
    engines: [],
  }), /base down/)
  // 房和方案都在，只差一次派发：停因要看得见，用户说一句就能接回来。
  assert.equal(room.workRound.blocked?.reason, 'setup')
  assert.equal(room.workRound.blocked?.stage, 0)
})
