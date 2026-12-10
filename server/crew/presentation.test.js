import assert from 'node:assert/strict'
import test from 'node:test'
import { presentRoom } from './presentation.js'

test('room presentation hides base fields and keeps the display host label', () => {
  const room = {
    id: 'room-1',
    state: 'active',
    roomType: 'chat',
    chatRoom: { id: 'base-room', sessionRef: 'session-1' },
    chatHost: { memberRef: 'base-host', name: 'LodgeHost1', displayName: 'Lodge 主持' },
    hiddenBaseMessages: ['base-message'],
    members: [{
      id: 'worker',
      name: '甲',
      body: { kind: 'base', ref: 'base-member', roomRef: 'base-room', sessionRef: 'session-1', engine: 'pi' },
    }],
    stages: [],
  }
  const presented = presentRoom(room, [])
  assert.equal(presented.chatRoom, undefined)
  assert.equal(presented.chatHost, undefined)
  assert.equal(presented.hiddenBaseMessages, undefined)
  assert.equal(presented.hostLabel, 'Lodge 主持')
  assert.deepEqual(presented.members[0].body, { kind: 'base', engine: 'pi' })
})

test('a chat room only shows the cast the host invited tonight', () => {
  const room = {
    id: 'room-chat',
    state: 'active',
    roomType: 'chat',
    members: [
      { id: 'a', name: '老周', body: { kind: 'base', ref: 'bot-a' } },
      { id: 'b', name: '小林', body: { kind: 'base', ref: 'bot-b' } },
      { id: 'c', name: '阿岚', body: { kind: 'base', ref: 'bot-c' } },
    ],
    chat: { castIds: ['a', 'c'] },
    stages: [],
  }
  const presented = presentRoom(room, [])
  assert.deepEqual(presented.members.map(member => member.name), ['老周', '阿岚'])
})

test('a studio round exposes its goal identity and derived status', () => {
  const room = {
    id: 'room-1',
    state: 'active',
    roomType: 'studio',
    members: [],
    stages: [],
    workRound: {
      id: 'round-1',
      goalId: 'goal-1',
      goal: '保存后刷新仍生效',
      status: 'active',
      startedAt: 12,
    },
  }
  const presented = presentRoom(room, [])
  assert.deepEqual(presented.goalState, {
    id: 'goal-1',
    roomId: 'room-1',
    title: '保存后刷新仍生效',
    status: 'open',
    startedAt: 12,
    completedAt: null,
  })
  assert.equal(presentRoom({ ...room, workRound: { ...room.workRound, status: 'completed', completedAt: 20 } }, []).goalState.status, 'done')
  assert.equal(presentRoom({ ...room, workRound: { ...room.workRound, status: 'failed' } }, []).goalState.status, 'blocked')
  assert.equal(presentRoom({ ...room, workRound: { ...room.workRound, status: 'superseded' } }, []).goalState.status, 'cancelled')
})

test('the goal projection wins over deriving from the current round', () => {
  const presented = presentRoom({
    id: 'room-1',
    roomType: 'studio',
    state: 'idle',
    stages: [],
    workRound: { id: 'round-1', goalId: 'goal-1', status: 'active', goal: '旧标题', startedAt: 12 },
    goalProjection: {
      id: 'goal-1',
      roomId: 'room-1',
      title: '跨轮目标',
      status: 'done',
      startedAt: 5,
      completedAt: 30,
    },
  }, [])
  assert.deepEqual(presented.goalState, {
    id: 'goal-1',
    roomId: 'room-1',
    title: '跨轮目标',
    status: 'done',
    startedAt: 5,
    completedAt: 30,
  })
  assert.equal('goalProjection' in presented, false)
})

test('a studio room exposes one items chain with the handoff card attached to its step', () => {
  const room = {
    id: 'room-1',
    state: 'active',
    roomType: 'studio',
    goal: '实现',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner' },
      { id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' },
    ],
    stages: [
      { title: '对齐', kind: 'decision', spine: true },
      { title: '实现', kind: 'deliverable', stepId: 'goal-1:step-0', contractRevision: 2 },
      { title: '收尾', kind: 'decision', spine: true },
    ],
    workRound: {
      id: 'round-1',
      goalId: 'goal-1',
      goal: '实现',
      plan: { contract: { revision: 2 } },
      status: 'active',
      startedAt: 1,
    },
  }
  const presented = presentRoom(room, [], [], [{
    id: 'h1', roundId: 'round-1', type: 'handoff.recorded', seq: 1, at: 2,
    payload: { from: 'planner', to: ['worker'], stage: 1, text: '@执行官 第 2 步「实现」交给你。' },
  }])
  const handoff = presented.items.find(item => item.kind === 'handoff')
  assert.equal(handoff.actor, 'planner')
  assert.equal(handoff.stepId, 'goal-1:step-0')
  assert.equal(handoff.contractRevision, 2)
  assert.equal(presented.items.every(item => typeof item.actor === 'string' && item.actor !== ''), true)
})

test('a studio room never exposes a chat host', () => {
  const room = {
    id: 'room-studio',
    state: 'active',
    roomType: 'studio',
    chatHost: { memberRef: 'base-host', name: 'LodgeHost1', displayName: 'Lodge 主持' },
    members: [],
    stages: [],
  }
  const presented = presentRoom(room, [])
  assert.equal(presented.chatHost, undefined)
  assert.equal(presented.hostLabel, '')
})

test('room events and state share one projected status and independence label', () => {
  const room = {
    id: 'room-1',
    state: 'active',
    busy: false,
    verifiers: ['verifier'],
    members: [{ id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-v', name: 'V' } }],
    openQuestion: null,
    independence: 'human',
    stages: [{ title: 'docs', kind: 'deliverable', state: 'active', deliverable: '写一份说明' }],
  }
  const messages = [
    { id: 'e-1', kind: 'evidence', seq: 1, meta: { stage: 0, kind: 'result' } },
    { id: 'v-1', kind: 'verdict', authorId: 'verifier', seq: 2, meta: { stage: 0, pass: true, evidenceId: 'e-1' } },
  ]
  const presented = presentRoom(room, messages)
  assert.deepEqual(presented.needsYou, { kind: 'signoff', stage: 0, label: '', actionable: false })
  assert.equal(presented.independenceLabel, '你来确认')
  assert.equal(room.needsYou, undefined, 'projection does not mutate the stored room')
})

test('the webhook token never leaves the room, only whether it is on', () => {
  const open = presentRoom({ id: 'room-wh', state: 'active', roomType: 'chat', webhook: { token: 'a'.repeat(48), createdAt: 1 } }, [])
  assert.deepEqual(open.webhook, { enabled: true })
  assert.equal(JSON.stringify(open).includes('a'.repeat(48)), false)
  assert.deepEqual(presentRoom({ id: 'room-wh2', state: 'active', roomType: 'chat' }, []).webhook, { enabled: false })
})

test('the room view counts facts gaps from the event ledger', () => {
  const presented = presentRoom(
    {
      id: 'room-gaps',
      state: 'active',
      roomType: 'studio',
      members: [],
      stages: [],
      workRound: { id: 'round-2', status: 'active' },
    },
    [],
    [],
    [
      { type: 'turn.facts_missing', roundId: 'round-1', payload: { kind: 'review', stage: 0, missing: ['delivery'], owner: 'platform' } },
      { type: 'turn.facts_missing', roundId: 'round-2', payload: { kind: 'dispatch', stage: 1, missing: ['goal'], owner: 'user' } },
    ],
  )
  // 默认只看当前这一轮；房间总数另给。
  assert.equal(presented.factGaps.count, 1)
  assert.deepEqual(presented.factGaps.byKind, { dispatch: 1 })
  assert.deepEqual(presented.factGaps.byFact, { goal: 1 })
  assert.deepEqual(presented.factGaps.byOwner, { user: 1 })
  assert.deepEqual(presented.factGaps.last, { kind: 'dispatch', stage: 1, missing: ['goal'], owner: 'user' })
  assert.equal(presented.factGaps.total, 2)
})

test('a studio room publishes one work state instead of making the caller infer it', () => {
  const room = {
    id: 'room-work',
    state: 'active',
    roomType: 'studio',
    members: [{ id: 'worker' }],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
  }
  const waiting = presentRoom(room, [], [{ id: 'as-1', stageIndex: 0, toMemberId: 'worker', reason: 'dispatch', sentAt: Date.now() }])
  assert.equal(waiting.workState.phase, 'waiting')
  assert.equal(waiting.workState.waitingOn.kind, 'worker')
  const acting = presentRoom({ ...room, busyMembers: ['worker'] }, [], [])
  assert.equal(acting.workState.phase, 'acting')
  assert.equal(acting.workState.acting.memberId, 'worker')
  const chat = presentRoom({ id: 'room-chat', state: 'active', roomType: 'chat', stages: [] }, [])
  assert.equal(chat.workState.because, 'not-studio')
})
