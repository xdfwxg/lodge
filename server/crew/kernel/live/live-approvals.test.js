import assert from 'node:assert/strict'
import test from 'node:test'
import { createLiveApprovals } from './approvals.js'

const setup = trust => {
  let room = {
    id: 'room-1',
    state: 'active',
    trust,
    members: [{ id: 'worker', role: 'worker', roleKind: 'executor', name: '执行', permissions: { read: true, exec: true, write: true }, toolSurface: [], skills: [], mcp: [], body: { kind: 'base', ref: 'bot-worker', name: '执行' } }],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    approvals: [],
  }
  const answered = []
  const events = []
  const messages = []
  const store = {
    readRoom: () => room,
    updateRoom: (id, mutate) => {
      const next = structuredClone(room)
      if (mutate(next) === null) return null
      room = next
      return room
    },
    appendEvent: (id, type, payload) => events.push({ type, payload }),
    appendMessage: (id, message) => messages.push(message),
  }
  const approvals = createLiveApprovals({
    store,
    engine: {
      capabilities: () => ({ approvals: true }),
      answerCard: async input => { answered.push(input); return { ok: true } },
    },
    emit: () => {},
    approvalTimeoutMs: 60_000,
  })
  const entry = {
    roomId: room.id,
    members: new Map([['worker', { sessionRef: 'thread-worker' }]]),
    heldCards: new Map(),
    approvalTimers: new Map(),
  }
  return { approvals, entry, answered, events, messages, room: () => room }
}

test('answered cards live in one bounded ledger on the room', async () => {
  const ctx = setup('verify')
  for (let index = 0; index < 201; index += 1) {
    await ctx.approvals.answerCard({
      entry: ctx.entry,
      roomId: 'room-1',
      memberId: 'worker',
      requestId: `q${index}`,
      message: '继续',
      refresh: () => {},
    })
  }
  assert.equal(ctx.room().cardAnswers.length, 200)
  assert.equal(ctx.room().cardAnswers.includes('q0'), false)
  assert.equal(ctx.room().cardAnswers.includes('q200'), true)
  const context = [...ctx.messages].reverse().find(message => message.kind === 'human-context')
  assert.equal(context.text, '继续')
  assert.equal(context.meta.source, 'answer')
})

test('a room at the pending limit denies the next external action', async () => {
  const ctx = setup('verify')
  ctx.room().policy = { files: 'direct', network: 'proxy', external: 'ask' }
  ctx.room().approvals = Array.from({ length: 50 }, (_, index) => ({
    id: `approval-${index}`,
    requestId: `request-${index}`,
    memberId: 'worker',
    state: 'pending',
  }))
  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 'request-new', action: 'exec', tool: 'Bash', subtitle: 'git push origin main' },
  }, () => {})
  assert.deepEqual(ctx.answered.at(-1), {
    sessionRef: 'thread-worker',
    requestId: 'request-new',
    behavior: 'deny',
  })
  assert.match(ctx.messages.at(-1).text, /待确认的操作已经有 50 个/)
})

test('a room that asks about changes holds a write before answering', async () => {
  const ctx = setup('verify')
  ctx.room().policy = { files: 'confirm', network: 'proxy', external: 'auto' }
  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 'w1', action: 'write', tool: 'Write', subtitle: 'src/a.js' },
  }, () => {})
  assert.equal(ctx.answered.length, 0)
  assert.equal(ctx.room().approvals.length, 1)
  assert.equal(ctx.room().approvals[0].kind, 'change')
  assert.equal(ctx.room().approvals[0].target, 'src/a.js')
})

test('a push is labelled as a push even when every step asks', async () => {
  const ctx = setup('verify')
  ctx.room().policy = { files: 'confirm', network: 'proxy', external: 'auto' }
  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 'p2', action: 'exec', tool: 'Bash', subtitle: 'git push origin main' },
  }, () => {})
  assert.equal(ctx.answered.length, 0)
  assert.equal(ctx.room().approvals[0].kind, 'push')
})

test('every step asks also holds a plain command', async () => {
  const ctx = setup('verify')
  ctx.room().policy = { files: 'confirm', network: 'proxy', external: 'auto' }
  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 'c1', action: 'exec', tool: 'Bash', subtitle: 'ls -la' },
  }, () => {})
  assert.equal(ctx.answered.length, 0)
  assert.equal(ctx.room().approvals[0].kind, 'change')
})

test('a member without read permission cannot use research tools', async () => {
  const ctx = setup('verify')
  ctx.room().members[0] = {
    ...ctx.room().members[0],
    permissions: {},
  }
  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 'r-web', action: 'exec', tool: 'WebFetch', subtitle: 'https://example.com' },
  }, () => {})
  assert.equal(ctx.answered.at(-1).behavior, 'deny')
})

test('a delete inside the member work copy is not held', async () => {
  const ctx = setup('verify')
  ctx.room().policy = { files: 'direct', network: 'proxy', external: 'ask' }
  ctx.room().worktrees = { worker: '/tmp/lodge-test-work/worker' }
  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 'rm1', action: 'exec', tool: 'Bash', subtitle: 'rm -rf .tmp' },
  }, () => {})
  assert.deepEqual(ctx.answered.at(-1), {
    sessionRef: 'thread-worker',
    requestId: 'rm1',
    behavior: 'allow',
  })
  assert.equal(ctx.room().approvals.length, 0)

  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 'rm2', action: 'exec', tool: 'Bash', subtitle: 'rm -rf /etc' },
  }, () => {})
  assert.equal(ctx.answered.length, 1)
  assert.equal(ctx.room().approvals[0].kind, 'delete')
})

test('a room that does not ask about external actions lets a push through', async () => {
  const ctx = setup('verify')
  ctx.room().policy = { files: 'direct', network: 'proxy', external: 'auto' }
  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 'p1', action: 'exec', tool: 'Bash', subtitle: 'git push origin main' },
  }, () => {})
  assert.deepEqual(ctx.answered.at(-1), {
    sessionRef: 'thread-worker',
    requestId: 'p1',
    behavior: 'allow',
  })
  assert.equal(ctx.room().approvals.length, 0)
})

test('read-only browser research needs a grant, not execution permission', async () => {
  const ctx = setup('verify')
  ctx.room().members = [{
    id: 'worker',
    role: 'worker',
    roleKind: 'planner',
    name: '规划师',
    permissions: { read: true },
    mcp: [{ server: 'chrome-devtools', approval: 'ask' }],
    body: { kind: 'base', ref: 'bot-worker' },
  }]
  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 'r-snapshot', action: 'exec', tool: 'mcp__chrome-devtools__take_snapshot' },
  }, () => {})
  assert.equal(ctx.answered.at(-1).behavior, 'allow')

  // 只读研究不算“改动”：房间选了每一步都问，看网页也不该被拦。
  ctx.room().policy = { files: 'confirm', network: 'proxy', external: 'ask' }
  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 'r-snapshot-2', action: 'exec', tool: 'mcp__chrome-devtools__take_snapshot' },
  }, () => {})
  assert.equal(ctx.answered.at(-1).behavior, 'allow')

  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 'r-click', action: 'exec', tool: 'mcp__chrome-devtools__click' },
  }, () => {})
  assert.equal(ctx.answered.at(-1).behavior, 'deny')
})

test('a member without a browser grant cannot take a snapshot', async () => {
  const ctx = setup('verify')
  ctx.room().members[0] = {
    ...ctx.room().members[0],
    permissions: { read: true },
  }
  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 'r-snapshot', action: 'exec', tool: 'mcp__chrome-devtools__take_snapshot' },
  }, () => {})
  assert.equal(ctx.answered.at(-1).behavior, 'deny')
})

test('a question card is answered once in the member thread', async () => {
  const ctx = setup('verify')
  const result = await ctx.approvals.answerCard({
    entry: ctx.entry,
    roomId: 'room-1',
    memberId: 'worker',
    requestId: 'q1',
    message: '选 A',
    refresh: () => {},
  })
  assert.equal(result.ok, true)
  assert.deepEqual(ctx.answered[0], {
    sessionRef: 'thread-worker',
    requestId: 'q1',
    behavior: 'answer',
    message: '选 A',
  })
  assert.equal(ctx.room().cardAnswers.includes('q1'), true)
  const again = await ctx.approvals.answerCard({
    entry: ctx.entry,
    roomId: 'room-1',
    memberId: 'worker',
    requestId: 'q1',
    message: '选 B',
    refresh: () => {},
  })
  assert.equal(again.ok, false)
  assert.equal(ctx.answered.length, 1)
})


// 真实现场：审批等超时和人的“可以做”几乎同时发生。超时只暂停房间、不替人决定；
// 人随后点的那一下仍然要生效，房间要自己恢复。
test('an approval that timed out can still be decided, and the room comes back', async () => {
  const ctx = setup('verify')
  ctx.room().policy = { files: 'direct', network: 'proxy', external: 'ask' }
  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 'race-1', action: 'exec', tool: 'Bash', subtitle: 'git push origin main' },
  }, () => {})
  const approval = ctx.room().approvals[0]
  assert.equal(approval.state, 'pending')
  // 超时那一拍：房间暂停等人，卡还在等。
  ctx.room().state = 'paused'
  ctx.room().pauseReason = 'approval'
  const result = await ctx.approvals.decideApproval({
    entry: ctx.entry,
    roomId: 'room-1',
    approvalId: approval.id,
    decision: 'allow',
    refresh: () => {},
  })
  assert.equal(result.ok, true)
  assert.deepEqual(ctx.answered.at(-1), {
    sessionRef: 'thread-worker',
    requestId: 'race-1',
    behavior: 'allow',
  })
  assert.equal(ctx.room().state, 'active', '回答之后房间自己恢复')
  assert.equal(ctx.room().approvals.find(item => item.id === approval.id).state, 'allowed')
})

test('a late expiry after the human decided does not deny anything', async () => {
  const ctx = setup('verify')
  ctx.room().policy = { files: 'direct', network: 'proxy', external: 'ask' }
  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 'race-2', action: 'exec', tool: 'Bash', subtitle: 'git push origin main' },
  }, () => {})
  const approval = ctx.room().approvals[0]
  await ctx.approvals.decideApproval({
    entry: ctx.entry,
    roomId: 'room-1',
    approvalId: approval.id,
    decision: 'allow',
    refresh: () => {},
  })
  const answered = ctx.answered.length
  // 持久队列里的过期项晚到：卡已经不在等，什么都不该做。
  await ctx.approvals.expireApprovals(ctx.entry, 'room-1', '确认超时')
  assert.equal(ctx.answered.length, answered, '迟到的超时不能再回答一次基座')
  assert.equal(ctx.room().state, 'active')
  assert.equal(ctx.room().approvals.find(item => item.id === approval.id).state, 'allowed')
})

test('two clicks in the same instant answer the base only once', async () => {
  const ctx = setup('verify')
  ctx.room().policy = { files: 'direct', network: 'proxy', external: 'ask' }
  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 'race-3', action: 'exec', tool: 'Bash', subtitle: 'git push origin main' },
  }, () => {})
  const approval = ctx.room().approvals[0]
  // 让第一次回答还在进行中，第二次点击必须被挡在门外。
  const original = ctx.approvals
  const first = original.decideApproval({
    entry: ctx.entry,
    roomId: 'room-1',
    approvalId: approval.id,
    decision: 'allow',
    refresh: () => {},
  })
  const second = await original.decideApproval({
    entry: ctx.entry,
    roomId: 'room-1',
    approvalId: approval.id,
    decision: 'allow',
    refresh: () => {},
  })
  const done = await first
  assert.equal(done.ok, true)
  assert.equal(second.ok, false)
  assert.match(second.reason, /正在处理/)
  assert.equal(ctx.answered.length, 1, '只回答基座一次')
})

test('a kind approved for this step stops asking until the step changes', async () => {
  const ctx = setup('verify')
  ctx.room().policy = { files: 'direct', network: 'proxy', external: 'ask' }
  // 第一步已经批过“推送”：同类动作直接放行，不出卡、只记账。
  ctx.room().shapeApprovals = { 0: { kinds: ['push'], at: 1 } }
  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 's1', action: 'exec', tool: 'Bash', subtitle: 'git push origin feature' },
  }, () => {})
  assert.deepEqual(ctx.answered.at(-1), { sessionRef: 'thread-worker', requestId: 's1', behavior: 'allow' })
  assert.equal(ctx.room().approvals.length, 0, '按步放行不再出卡')
  // 换一类仍然要问。
  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 's2', action: 'exec', tool: 'Bash', subtitle: 'npm install left-pad' },
  }, () => {})
  assert.equal(ctx.room().approvals.length, 1)
  assert.equal(ctx.room().approvals[0].kind, 'install')
  assert.equal(ctx.room().approvals[0].shapeApplies, true)
})

test('allowing one action grants that kind to the rest of the step', async () => {
  const ctx = setup('verify')
  ctx.room().policy = { files: 'direct', network: 'proxy', external: 'ask' }
  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 'g1', action: 'exec', tool: 'Bash', subtitle: 'git push origin main' },
  }, () => {})
  const approval = ctx.room().approvals[0]
  await ctx.approvals.decideApproval({
    entry: ctx.entry,
    roomId: 'room-1',
    approvalId: approval.id,
    decision: 'allow',
    refresh: () => {},
  })
  assert.deepEqual(ctx.room().shapeApprovals?.[0]?.kinds, ['push'])
  assert.ok(ctx.messages.some(message => /这一步里同类的动作会按这次批准直接放行/.test(message.text ?? '')))
  // 下一次同类动作不再出卡。
  await ctx.approvals.answerPermission(ctx.entry, 'worker', {
    card: { requestType: 'permission', requestId: 'g2', action: 'exec', tool: 'Bash', subtitle: 'git push origin main' },
  }, () => {})
  assert.equal(ctx.room().approvals.length, 1, '还是最早那张，不再新增')
  assert.deepEqual(ctx.answered.at(-1), { sessionRef: 'thread-worker', requestId: 'g2', behavior: 'allow' })
})
