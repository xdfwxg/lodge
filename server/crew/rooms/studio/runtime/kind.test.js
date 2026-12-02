import assert from 'node:assert/strict'
import test from 'node:test'
import { roomKinds } from '../../kinds.js'
import { studioKind } from './kind.js'
import { stopOf } from '../../../stop.js'

const fallback = {
  worker: { requested: 'codex-cli', actual: 'claude', reason: 'missing' },
}

const messageOf = independence => roomKinds
  .find(kind => kind.id === 'studio')
  .initialMessages({
    room: { independence },
    workspaces: { environment: {} },
    engineFallbacks: fallback,
  })[0].text

test('a fallback that keeps a different verifier vendor stays independent', () => {
  const text = messageOf('vendor')
  assert.match(text, /实际跑的是 Claude/)
  assert.match(text, /仍由另一个程序独立复核/)
  assert.doesNotMatch(text, /不是独立复核/)
})

test('a same-vendor fallback says the review is not independent', () => {
  const text = messageOf('none')
  assert.match(text, /不是独立复核/)
})

test('reworking a step clears its old review timeout', () => {
  const room = {
    state: 'active',
    assignments: [],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    members: [{ id: 'verifier', name: '验收员', role: 'verifier' }],
  }
  const evidence = { id: 'e1', kind: 'evidence', seq: 1, ts: 1000, meta: { stage: 0, kind: 'result' } }
  const timeout = {
    id: 't1',
    kind: 'system',
    seq: 2,
    ts: 2000,
    meta: { kind: 'review_timeout', stage: 0, verifiers: ['verifier'] },
  }
  assert.equal(stopOf(room, [evidence, timeout]).kind, 'review-timeout')
  const rework = { id: 'r1', kind: 'rework', seq: 3, ts: 3000, meta: { stage: 0 } }
  // 重做已经派出去：平台手上有活，旧的复核超时不再算待办。
  const dispatched = { ...room, assignments: [{ stageIndex: 0, reason: 'rework', toMemberId: 'worker' }] }
  assert.equal(stopOf(dispatched, [evidence, timeout, rework]), null)
})

test('a rework the platform already dispatched is not a card for the user', () => {
  const room = {
    state: 'active',
    assignments: [],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    verifiers: ['v1'],
    members: [
      { id: 'worker', name: '执行官', role: 'worker' },
      { id: 'v1', name: '验收员', role: 'verifier' },
    ],
    // 退回之后平台已经把重做派出去了：这几秒里房间在做事，不在等人。
    assignments: [{ id: 'a1', stageIndex: 0, toMemberId: 'worker', reason: 'rework' }],
  }
  const messages = [
    { id: 'e1', kind: 'evidence', seq: 1, ts: 1000, meta: { stage: 0, kind: 'result' } },
    { id: 'r1', kind: 'rework', seq: 2, ts: 1100, meta: { stage: 0 } },
    { id: 'e2', kind: 'evidence', seq: 3, ts: 1200, meta: { stage: 0, kind: 'result' } },
    { id: 'v1-r', kind: 'verdict', authorId: 'v1', seq: 4, ts: 1300, meta: { stage: 0, pass: false, evidenceId: 'e2' } },
  ]
  assert.equal(stopOf(room, messages), null)
  // 返工账落了但派工不在：房间不再按时间判停；等下一次事件，卡由监督面开。
  assert.equal(stopOf({ ...room, assignments: [] }, messages), null)
  // 退回之后返工账没落下（路由没走通），才是需要人处理的“待重做”。
  const unrouted = messages.filter(message => message.kind !== 'rework')
  assert.equal(stopOf({ ...room, assignments: [] }, unrouted)?.kind, 'rework')
})

test('a handoff nobody picked up stays waiting; the room does not judge it by time', () => {
  const now = Date.now()
  const room = {
    state: 'active',
    assignments: [],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    verifiers: ['v1'],
    members: [
      { id: 'planner', name: '规划师', role: 'lead' },
      { id: 'worker', name: '执行官', role: 'worker' },
      { id: 'v1', name: '验收员', role: 'verifier' },
    ],
    busyMembers: [],
  }
  const sent = {
    id: 'a1', stageIndex: 0, toMemberId: 'worker', reason: 'dispatch',
    sentAt: now - 5 * 60_000, createdAt: now - 5 * 60_000,
  }
  // 交接还开着，就只是“在等这位成员”；活不活由监督面按心跳回答。
  assert.equal(stopOf({ ...room, assignments: [sent] }, []), null)
  assert.equal(stopOf({ ...room, busyMembers: ['worker'], assignments: [sent] }, []), null)
  const asked = { id: 'd1', stageIndex: 0, toMemberId: 'planner', reason: 'decision', sentAt: now - 4 * 60_000 }
  assert.equal(stopOf({ ...room, assignments: [asked] }, []), null)
})

test('a repeated review timeout names the verifier once', () => {
  const room = {
    state: 'active',
    assignments: [],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    members: [{ id: 'verifier', name: '验收员', role: 'verifier' }],
  }
  const evidence = { id: 'e1', kind: 'evidence', seq: 1, ts: 1000, meta: { stage: 0, kind: 'result' } }
  const timeout = {
    id: 't1',
    kind: 'system',
    seq: 2,
    ts: 2000,
    meta: { kind: 'review_timeout', stage: 0, verifiers: ['verifier', 'verifier'] },
  }
  assert.equal(stopOf(room, [evidence, timeout]).label, '我没能把这步验收完')
})

test('the alignment round keeps only the planner in the base room chat', () => {
  const members = [
    { id: 'planner', name: '规划师', role: 'lead' },
    { id: 'executor', name: '执行官', role: 'worker' },
    { id: 'verifier', name: '验收员', role: 'verifier' },
  ]
  assert.deepEqual(
    studioKind.chatMembersOf({ stages: [{ title: '目标对齐', state: 'pending' }], members }),
    ['planner'],
  )
  assert.deepEqual(
    studioKind.chatMembersOf({ stages: [{ title: '目标对齐', state: 'active' }], members }),
    ['planner'],
  )
  assert.deepEqual(
    studioKind.chatMembersOf({ stages: [{ title: '实现', state: 'active' }], members }),
    ['planner', 'executor', 'verifier'],
  )
})

test('a finished review is shown even when a member is still marked busy', () => {
  const room = {
    state: 'active',
    assignments: [],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    members: [{ id: 'verifier', name: '验收员', role: 'verifier' }],
    busyMembers: ['verifier'],
  }
  const timeout = {
    id: 't1',
    kind: 'system',
    seq: 2,
    ts: 2000,
    meta: { kind: 'review_timeout', stage: 0, verifiers: ['verifier'] },
  }
  const need = stopOf(room, [timeout])
  assert.equal(need?.kind, 'review-timeout')
  assert.equal(need?.label, '我没能把这步验收完')
})

test('a review that never got a valid verdict says so in its own words', () => {
  const room = {
    state: 'active',
    assignments: [],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    members: [{ id: 'verifier', name: '验收员', role: 'verifier' }],
    busyMembers: ['verifier'],
  }
  const timeout = {
    id: 't1',
    kind: 'system',
    seq: 2,
    ts: 2000,
    meta: { kind: 'review_timeout', stage: 0, verifiers: ['verifier'], reason: 'invalid' },
  }
  const need = stopOf(room, [timeout])
  assert.equal(need?.kind, 'review-timeout')
  assert.equal(need?.label, '我没能把这步验收完')
  assert.match(need?.detail ?? '', /再试一次/)
})

test('a stage whose handoff failed hands the room back instead of sitting on 待处理', () => {
  // 真房（第 31 轮）：执行官的回合被基座按空转窗口停下，交接记成失败，
  // 房间只写「这一步没有交回结果；待处理」而 needsYou 是空的——人没有下一步可点。
  const room = {
    state: 'active',
    assignments: [],
    stages: [{ title: '交付证明', kind: 'deliverable', state: 'active' }],
    members: [
      { id: 'executor', name: '执行官', role: 'worker' },
      { id: 'verifier', name: '验收员', role: 'verifier' },
    ],
    assignments: [{
      id: 'a1',
      stageIndex: 0,
      toMemberId: 'executor',
      reason: 'dispatch',
      status: 'failed',
      closedAt: 1001,
      closeReason: 'failed',
      createdAt: 1000,
    }],
  }
  const need = stopOf(room, [])
  assert.equal(need?.kind, 'blocked')
  assert.equal(need?.stage, 0)
  assert.equal(need?.label, '执行官这一步没跑完')
  assert.match(need?.detail ?? '', /再试一次/)

  // 有了这一步的结果就不再催：交接失败只说明这一拍没交回。
  const evidence = { id: 'e1', kind: 'evidence', seq: 1, ts: 2000, meta: { stage: 0, kind: 'result' } }
  assert.notEqual(stopOf(room, [evidence])?.kind, 'blocked')

  // 平台已经派了返工：旧那一拍失败是过去的事，正在做的这一拍不该再挂“卡住了”。
  room.assignments.push({
    id: 'a2',
    stageIndex: 0,
    toMemberId: 'executor',
    reason: 'rework',
    sentAt: Date.now(),
    // 真实时间戳：交接有到期时间，刚派出去的不算“丢了”。
    createdAt: Date.now(),
  })
  assert.equal(stopOf(room, []), null)

  // 返工那一拍已经交回、平台正要催它补交：旧那一拍的失败也不该冒成“没跑完”。
  // 真实评测 verify-catch：返工回合结束后被误判成停住，无人值守的运行就此收工。
  room.assignments.at(-1).submittedAt = Date.now()
  assert.notEqual(stopOf(room, [])?.kind, 'blocked')
})

test('a review that never started says so instead of "the verifier is looking"', () => {
  const room = {
    state: 'active',
    assignments: [],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    verifiers: ['v1'],
    members: [
      { id: 'worker', name: '执行官', role: 'worker' },
      { id: 'v1', name: '验收员', role: 'verifier' },
    ],
    assignments: [{ id: 'a1', stageIndex: 0, toMemberId: 'worker', submittedAt: 1000, reason: 'dispatch' }],
  }
  const evidence = { id: 'e1', kind: 'evidence', seq: 1, ts: 1000, meta: { stage: 0, kind: 'result' } }
  // 有结果、没有判定、复核还没派：这一步在等复核；不按时间判“没开始”。
  assert.equal(stopOf(room, [evidence]), null)

  // 复核真的派出去了：同样在等，不是一张卡。
  const reviewing = {
    ...room,
    assignments: [...room.assignments, { id: 'a2', stageIndex: 0, toMemberId: 'v1', sentAt: Date.now(), reason: 'review' }],
  }
  assert.equal(stopOf(reviewing, [evidence]), null)
})

test('a result that just landed does not flash "review never started"', () => {
  const room = {
    state: 'active',
    assignments: [],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    verifiers: ['v1'],
    members: [{ id: 'worker', name: '执行官', role: 'worker' }, { id: 'v1', name: '验收员', role: 'verifier' }],
    assignments: [{ id: 'a1', stageIndex: 0, toMemberId: 'worker', submittedAt: Date.now(), reason: 'dispatch' }],
  }
  const fresh = { id: 'e1', kind: 'evidence', seq: 1, ts: Date.now(), meta: { stage: 0, kind: 'result' } }
  // 刚落地和过了很久都一样：这一步在等复核，不按时间制造假停。
  assert.equal(stopOf(room, [fresh]), null)
  const old = {
    ...room,
    assignments: room.assignments.map(item => ({ ...item, submittedAt: Date.now() - 90_000 })),
  }
  assert.equal(stopOf(old, [{ ...fresh, ts: Date.now() - 90_000 }]), null)
  // 复核交接已经发出去（哪怕还没回报）：平台手上有活，不是待办。
  const sent = {
    ...room,
    assignments: [...room.assignments, { id: 'a2', stageIndex: 0, toMemberId: 'v1', reason: 'review', createdAt: Date.now() }],
  }
  assert.equal(stopOf(sent, [fresh]), null)
})

test('an active step with nothing in flight is not a clock-based stall', () => {
  // 房间不再按时间判停；没有任何跑着的回合时，卡由监督面或人处理。
  const room = {
    state: 'active',
    assignments: [],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    members: [{ id: 'verifier', name: '验收员', role: 'verifier' }],
    verifiers: ['verifier'],
  }
  assert.equal(stopOf(room, []), null)
  assert.equal(stopOf({ ...room, busyMembers: ['worker'] }, []), null)
  assert.equal(stopOf({ ...room, assignments: [{ stageIndex: 0, reason: 'dispatch', toMemberId: 'worker' }] }, []), null)
})

test('a turn that just ended and an old activity are both not stalls', () => {
  const room = {
    state: 'active',
    assignments: [],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    verifiers: ['v1'],
    members: [{ id: 'worker', name: '执行官', role: 'worker' }, { id: 'v1', name: '验收员', role: 'verifier' }],
  }
  const activity = { id: 'a1', kind: 'activity', authorId: 'worker', seq: 1, ts: Date.now(), meta: {} }
  assert.equal(stopOf(room, [activity]), null)
  assert.equal(stopOf(room, [{ ...activity, ts: Date.now() - 3 * 60_000 }]), null)
})
