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
  const dispatched = { ...room, assignments: [{ stageIndex: 0, reason: 'rework', status: 'sent', toMemberId: 'worker' }] }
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
    assignments: [{ id: 'a1', stageIndex: 0, toMemberId: 'worker', status: 'sent', reason: 'rework' }],
  }
  const messages = [
    { id: 'e1', kind: 'evidence', seq: 1, ts: 1000, meta: { stage: 0, kind: 'result' } },
    { id: 'r1', kind: 'rework', seq: 2, ts: 1100, meta: { stage: 0 } },
    { id: 'e2', kind: 'evidence', seq: 3, ts: 1200, meta: { stage: 0, kind: 'result' } },
    { id: 'v1-r', kind: 'verdict', authorId: 'v1', seq: 4, ts: 1300, meta: { stage: 0, pass: false, evidenceId: 'e2' } },
  ]
  assert.equal(stopOf(room, messages), null)
  // 返工账落了但派工不在（handoff 没发出去、回合没起来）：不能装作“还在做”，
  // 如实说停住了，给人一条“继续”的出路。
  assert.equal(stopOf({ ...room, assignments: [] }, messages)?.kind, 'stalled')
  // 退回之后返工账没落下（路由没走通），才是需要人处理的“待重做”。
  const unrouted = messages.filter(message => message.kind !== 'rework')
  assert.equal(stopOf({ ...room, assignments: [] }, unrouted)?.kind, 'rework')
})

test('a handoff nobody picked up stops counting as work in progress', () => {
  // 真房：重派被去重吞掉，交接停在 sent；房间以“进行中”晾了十五分钟才等到租约超时。
  // “在做”是一份有到期时间的声明：两分钟没人接、没有动静，就不是在做。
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
    id: 'a1', stageIndex: 0, toMemberId: 'worker', status: 'sent', reason: 'dispatch',
    sentAt: now - 5 * 60_000, createdAt: now - 5 * 60_000,
  }
  assert.equal(stopOf({ ...room, assignments: [sent] }, [])?.kind, 'stalled')
  // 刚派出去的两分钟内不算：派活本身要几秒到几十秒。
  assert.equal(stopOf({ ...room, assignments: [{ ...sent, sentAt: now - 10_000, createdAt: now - 10_000 }] }, []), null)
  // 这位成员在忙，或者一分钟前还有动静：是真在做，不是丢了。
  assert.equal(stopOf({ ...room, busyMembers: ['worker'], assignments: [sent] }, []), null)
  assert.equal(stopOf({ ...room, assignments: [sent] }, [
    { id: 'm1', kind: 'activity', authorId: 'worker', ts: now - 60_000, meta: {} },
  ]), null)
  // 回过一句、然后四分钟没动静：沉默从最后一次动静算起，这一拍同样算丢了。
  // 只按“派出去之后出现过没有”算的话，一次回复就能把这一拍永久算成在做（真房：规划师回了一句没交回，房间晾住）。
  assert.equal(stopOf({ ...room, assignments: [sent] }, [
    { id: 'm1', kind: 'chat', authorId: 'worker', ts: now - 4 * 60_000, meta: {} },
  ])?.kind, 'stalled')
  // 问规划师的那一拍没人接（真房晾了十八分钟）：同样当场说出来。
  const asked = { id: 'd1', stageIndex: 0, toMemberId: 'planner', status: 'sent', reason: 'decision', sentAt: now - 4 * 60_000 }
  assert.equal(stopOf({ ...room, assignments: [asked] }, [])?.kind, 'stalled')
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
    assignments: [{ id: 'a1', stageIndex: 0, toMemberId: 'worker', status: 'reported', submittedAt: 1000, reason: 'dispatch' }],
  }
  const evidence = { id: 'e1', kind: 'evidence', seq: 1, ts: 1000, meta: { stage: 0, kind: 'result' } }
  // 有结果、没有判定、也没有任何复核交接在外面：这不是“在看”，是“没开始”。
  const need = stopOf(room, [evidence])
  assert.equal(need?.kind, 'review-timeout')
  assert.equal(need?.label, '我没能把这步验收完')

  // 复核真的派出去了才算“在看”。
  const reviewing = {
    ...room,
    assignments: [...room.assignments, { id: 'a2', stageIndex: 0, toMemberId: 'v1', status: 'sent', sentAt: Date.now(), reason: 'review' }],
  }
  // 复核真的在跑时不是一张卡：平台手上还有活。
  assert.equal(stopOf(reviewing, [evidence]), null)
})

test('a result that just landed does not flash "review never started"', () => {
  const room = {
    state: 'active',
    assignments: [],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    verifiers: ['v1'],
    members: [{ id: 'worker', name: '执行官', role: 'worker' }, { id: 'v1', name: '验收员', role: 'verifier' }],
    assignments: [{ id: 'a1', stageIndex: 0, toMemberId: 'worker', status: 'reported', submittedAt: Date.now(), reason: 'dispatch' }],
  }
  const fresh = { id: 'e1', kind: 'evidence', seq: 1, ts: Date.now(), meta: { stage: 0, kind: 'result' } }
  // 刚落地：等待复核启动的宽限期内不制造假停（从结果证据推，不靠标记）。
  assert.equal(stopOf(room, [fresh]), null)
  // 超过等待上限还是一次复核尝试都没有：如实说“复核没开始”。
  const old = {
    ...room,
    assignments: room.assignments.map(item => ({ ...item, submittedAt: Date.now() - 90_000 })),
  }
  assert.equal(stopOf(old, [{ ...fresh, ts: Date.now() - 90_000 }])?.label, '我没能把这步验收完')
  // 复核交接已经发出去（哪怕还没回报）：平台手上有活，不是待办。
  const sent = {
    ...room,
    assignments: [...room.assignments, { id: 'a2', stageIndex: 0, toMemberId: 'v1', status: 'sent', reason: 'review', createdAt: Date.now() }],
  }
  assert.equal(stopOf(sent, [fresh]), null)
})

test('an active step with nobody working and nothing waiting is a visible stall, not silence', () => {
  // 房间的不变量：要么有人/派工在跑，要么有一件要人处理的事。
  // 以前这里返回 null，界面什么都不显示，人只能干等（真房两次半小时）。
  const room = {
    state: 'active',
    assignments: [],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    members: [{ id: 'verifier', name: '验收员', role: 'verifier' }],
    verifiers: ['verifier'],
  }
  const need = stopOf(room, [])
  assert.equal(need.kind, 'stalled')
  assert.equal(need.stage, 0)
  assert.match(need.detail, /继续/)

  // 有人在跑就不算停住。
  assert.equal(stopOf({ ...room, busyMembers: ['worker'] }, []), null)
  assert.equal(stopOf({ ...room, assignments: [{ stageIndex: 0, reason: 'dispatch', status: 'sent', toMemberId: 'worker' }] }, []), null)
})

test('a turn that just ended is not called stalled while the platform folds its result', () => {
  const room = {
    state: 'active',
    assignments: [],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    verifiers: ['v1'],
    members: [{ id: 'worker', name: '执行官', role: 'worker' }, { id: 'v1', name: '验收员', role: 'verifier' }],
  }
  const activity = { id: 'a1', kind: 'activity', authorId: 'worker', seq: 1, ts: Date.now(), meta: {} }
  assert.equal(stopOf(room, [activity]), null)
  // 活动是两分钟以前的：安静期过了，如实说停住。
  assert.equal(stopOf(room, [{ ...activity, ts: Date.now() - 3 * 60_000 }])?.kind, 'stalled')
})
