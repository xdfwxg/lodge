import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import { parseVerdict, proofCall, makeRoom, fakeStore } from './live-turn-fixtures.test.js'
import { createHandoff } from '../delivery/handoff.js'
import { createStageIntegrator } from '../delivery/integration.js'
import { createReviewCoordinator } from '../acceptance/review.js'
import { createLiveTurns } from './turns.js'
import { REVIEW_TIMEOUT, deliverableStageIndex, parsePlannerDecision } from './turn-utils.js'
import { registerWorkspaceProvider } from '../../../workspace/index.js'

test('live turn helpers keep stage and verdict semantics', async () => {
  assert.equal(parseVerdict('PASS\nlooks good'), true)
  assert.equal(parseVerdict('**REJECT**\nnot yet'), false)
  assert.equal(parseVerdict('验收通过，盲审结果如下：\n证据一致'), true)
  assert.equal(parseVerdict('不通过：证据不一致'), false)
  assert.equal(parseVerdict('**阶段 2 验收：通过 ✅**\n证据一致'), true)
  assert.equal(parseVerdict('阶段 2 验收：退回\n证据不足'), false)
  assert.equal(parseVerdict('盲审结论：**通过** ✅\n证据一致'), true)
  assert.equal(parseVerdict('盲审结论：无法通过\n证据不足'), false)
  assert.equal(deliverableStageIndex(makeRoom({
    stages: [
      { title: 'align', kind: 'decision', state: 'passed' },
      { title: 'impl', kind: 'deliverable', state: 'active' },
    ],
  })), 1)
  assert.deepEqual(parsePlannerDecision('返工\n改成写入欢迎语'), { kind: 'rework', note: '改成写入欢迎语' })
  assert.deepEqual(parsePlannerDecision('REWORK\nredo it'), { kind: 'rework', note: 'redo it' })
  assert.equal(parsePlannerDecision('交给人\n需要你决定权限').kind, 'human')
})

test('a verifier reply without a verdict is nudged, then expires the review', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt, options = {}) => {
      sent.push({ memberId, prompt, options })
      return { messageId: `m${sent.length}` }
    },
    updateTasks: () => {},
  })
  await review.request(0)
  const projection = store.messages.find(message => (
    message.meta?.kind === 'handoff' && message.meta?.reason === 'review'
  ))
  assert.match(projection.text, /@验收员 第 1 步「impl」结果好了，请复核/)
  // 系统发的交接带着身份标记：它写着执行官的名字，但说话的是系统。
  assert.equal(projection.meta.authorKind, 'system')
  assert.equal(await review.consume({
    turn: { reply: '我看了证据，还需要再看看' },
    memberId: 'verifier',
    turnId: 't1',
    room,
  }), true)
  assert.equal(review.isBusy(), true)
  assert.ok(!store.messages.some(message => message.kind === 'verdict'))
  assert.match(sent.at(-1).prompt, /submit_verdict/)
  // 催问也不能回到群里：否则验收员下一次醒来的上下文就又带上了执行对话。
  assert.equal(sent.at(-1).options.privateRoom, true)

  assert.equal(await review.consume({
    turn: { reply: '还是没结论' },
    memberId: 'verifier',
    turnId: 't2',
    room,
  }), true)
  // 第二次仍然只催“交判定”；第三次都没有才收口。
  assert.equal(review.isBusy(), true)
  assert.equal(await review.consume({
    turn: { reply: '还是没有' },
    memberId: 'verifier',
    turnId: 't3',
    room,
  }), true)
  assert.equal(review.isBusy(), false)
  assert.ok(store.messages.some(message => message.meta?.kind === 'review_timeout'))
  assert.ok(!store.messages.some(message => message.kind === 'verdict'))
})

test('a PASS on a delivery whose proof cannot rerun goes back to the executor', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    authorId: 'executor',
    kind: 'evidence',
    meta: {
      stage: 0,
      kind: 'result',
      diff: '',
      changedFiles: ['hello.txt'],
      proof: { status: 'failed', error: '证明的 step 没跑绿：read hello.txt' },
    },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    updateTasks: () => {},
  })
  await review.request(0)
  const call = input => ({ name: 'mcp__lodge_gate__submit_verdict', input: JSON.stringify(input) })
  assert.equal(await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [call({ decision: 'PASS', reason: '好', outsideDiff: '无', coverage: [{ item: 'ship it', evidence: '读了改动文件' }], falsify: [{ command: 'node --test' }] }), proofCall],
  }), true)
  const verdict = store.messages.find(message => message.kind === 'verdict')
  assert.equal(verdict.meta.pass, false)
  assert.match(verdict.text, /复核副本里没有跑绿/)
  assert.equal(verdict.meta.judgment.platformRejected, 'proof')
  const rework = store.messages.find(message => message.kind === 'rework')
  assert.equal(rework.meta.source, 'platform')
  assert.match(rework.meta.note, /read hello\.txt/)
  // 退回直接进执行官手里，不把房间停在“等人点重试”。
  assert.ok(sent.some(item => item.memberId === 'executor' && item.prompt.includes('read hello.txt')))
  assert.equal(review.isBusy(), false)
})

test('a counterexample that runs red on the delivery is a reject, even if the verifier says PASS', async () => {
  // 真房：验收员自己跑出了反例，却还是提交 PASS。平台亲手跑出来的事实不能被判定改掉。
  const room = makeRoom({ verifiers: ['verifier'] })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    authorId: 'executor',
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', diff: '', changedFiles: ['hello.txt'] },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: ({ command }) => (String(command).includes('rm -rf hello.txt')
      ? { status: 'failed', exit: 1 }
      : { status: 'passed', exit: 0 }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    updateTasks: () => {},
  })
  await review.request(0)
  const call = input => ({ name: 'mcp__lodge_gate__submit_verdict', input: JSON.stringify(input) })
  const submit = turnId => review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId,
    room,
    calls: [call({
      decision: 'PASS',
      reason: '我看行',
      outsideDiff: '无',
      coverage: [{ item: 'ship it', evidence: '读了改动文件' }],
      falsify: [{ command: 'rm -rf hello.txt' }],
    }), proofCall],
  })
  // 第一次：先把红的命令交回验收员——它可能是在故意测“坏输入要被抓住”。
  assert.equal(await submit('t1'), true)
  assert.ok(!store.messages.some(message => message.kind === 'verdict'))
  assert.match(sent.at(-1).prompt, /跑红/)
  // 第二次仍然红：按平台跑出来的事实拒收。
  assert.equal(await submit('t2'), true)
  const verdict = store.messages.find(message => message.kind === 'verdict')
  assert.equal(verdict?.meta?.pass, false)
  assert.equal(verdict?.meta?.judgment?.platformRejected, 'falsify')
  assert.match(verdict?.text ?? '', /反例在交付上跑红/)
  assert.equal(store.messages.find(message => message.kind === 'rework')?.meta?.source, 'platform')
  assert.equal(review.isBusy(), false)
})

test('a counterexample that times out is not treated as red', async () => {
  // 真房：验收员的检查命令在平台上超时。超时是“没跑成”，不是找到反例；
  // 先让它换一条能在时限内跑完的检查，仍不行就照实收下判定并记进证据。
  const room = makeRoom({ verifiers: ['verifier'] })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    authorId: 'executor',
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', diff: '', changedFiles: ['hello.txt'] },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'timeout', exit: null }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    updateTasks: () => {},
  })
  await review.request(0)
  const call = input => ({ name: 'mcp__lodge_gate__submit_verdict', input: JSON.stringify(input) })
  const submit = turnId => review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId,
    room,
    calls: [call({
      decision: 'PASS',
      reason: '我看行',
      outsideDiff: '无',
      coverage: [{ item: 'ship it', evidence: '读了改动文件' }],
      falsify: [{ command: 'sleep 999' }],
    }), proofCall],
  })
  // 第一次：让验收员换一条能在时限内跑完的检查。
  assert.equal(await submit('t1'), true)
  assert.ok(!store.messages.some(message => message.kind === 'verdict'))
  assert.match(sent.at(-1).prompt, /没有在时限内跑完/)
  // 第二次仍然超时：收下判定，标成“反例没跑成”，不据此退回。
  assert.equal(await submit('t2'), true)
  const verdict = store.messages.find(message => message.kind === 'verdict')
  assert.equal(verdict?.meta?.pass, true)
  assert.equal(verdict?.meta?.judgment?.falsifyUnverified, true)
  assert.equal(store.messages.some(message => message.kind === 'rework'), false)
})

test('a counterexample that builds both states itself is recorded, not rejected', async () => {
  // 真房：验收员的命令自己 git archive 旧版本再补上新检查，两边都绿是对的。
  // 平台只认“在交付上跑红”这个事实；这条命令够不够狠是验收员的判断，记进证据给人看。
  registerWorkspaceProvider('test-both-green', {
    capabilities: () => ({}),
    isolatedCopy: ({ ref }) => ({ path: `/base-${ref}` }),
    removeIsolatedCopy: () => {},
  })
  const room = makeRoom({
    verifiers: ['verifier'],
    workspace: { provider: 'test-both-green' },
    repoPath: '/repo',
    worktrees: { verifier: '/verifier' },
    stageBases: { 0: 'base1' },
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    authorId: 'executor',
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', diff: '', changedFiles: ['hello.txt'] },
  })
  const command = 'tmp=$(mktemp -d) && git archive HEAD | tar -x -C "$tmp" && cp tools/check.mjs "$tmp/" && node "$tmp/check.mjs"'
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed', exit: 0 }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => ({ messageId: `${memberId}-${prompt.length}` }),
    updateTasks: () => {},
  })
  await review.request(0)
  const call = input => ({ name: 'mcp__lodge_gate__submit_verdict', input: JSON.stringify(input) })
  await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [call({
      decision: 'PASS',
      reason: '旧版本上 check.mjs 确实红',
      outsideDiff: '无',
      coverage: [{ item: 'ship it', evidence: '读了改动文件' }],
      falsify: [{ command, note: '旧版本里没有 hello.txt，check.mjs 跑红' }],
    }), proofCall],
  })
  const verdict = store.messages.find(message => message.kind === 'verdict')
  assert.equal(verdict?.meta?.pass, true)
  assert.equal(verdict?.meta?.judgment?.falsifyRuns?.[0]?.command, command)
  assert.equal(verdict?.meta?.judgment?.falsifyRuns?.[0]?.run?.status, 'passed')
  assert.equal(verdict?.meta?.judgment?.falsifyRuns?.[0]?.base?.status, 'passed')
})

test('a review times out on silence, not on work', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  try {
    const room = makeRoom({
      verifiers: ['verifier'],
    })
    const store = fakeStore(room)
    store.appendMessage('room-1', {
      kind: 'evidence',
      meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
    })
    const review = createReviewCoordinator({
      runCommand: () => ({ status: 'passed' }),
      store,
      roomId: 'room-1',
      emit: () => {},
      sendToMember: async () => ({ messageId: 'm1' }),
      updateTasks: () => {},
    })
    await review.request(0)
    // 验收员还在跑命令：房间里能看到它自己的活动，就不算沉默。
    store.appendMessage('room-1', {
      kind: 'activity',
      authorId: 'verifier',
      text: 'bash',
      ts: Date.now() + 60_000,
    })
    mock.timers.tick(REVIEW_TIMEOUT)
    assert.ok(!store.messages.some(message => message.meta?.kind === 'review_timeout'), '还在干活时不超时')
    mock.timers.tick(REVIEW_TIMEOUT)
    assert.ok(store.messages.some(message => message.meta?.kind === 'review_timeout'), '真沉默满一个窗口才结束')
    assert.ok(!store.messages.some(message => message.kind === 'verdict'))
  } finally {
    mock.timers.reset()
  }
})

test('a text verdict is judged by the same checks as a tool verdict', async () => {
  const room = makeRoom({ verifiers: ['verifier'] })
  room.members.find(member => member.id === 'verifier').body.roomTools = ['lodge_gate']
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '', changedFiles: ['README.md'] },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    updateTasks: () => {},
  })
  await review.request(0)
  // 只写了“通过”、没有判定 json：通道是自由的，但覆盖表、反例这些检查一样要过。
  assert.equal(await review.consume({
    turn: { reply: '通过，没问题。' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [{ name: 'Read', step: { target: 'README.md' } }],
  }), true)
  assert.ok(!store.messages.some(message => message.kind === 'verdict'))
  assert.match(sent.at(-1).prompt, /diff 之外|覆盖表|coverage/)
  // 文本 json 带全了判定内容，且这一回合真的读过改动文件：和工具提交一样算数。
  const verdictJson = JSON.stringify({
    decision: 'PASS',
    reason: '好',
    outsideDiff: '无',
    coverage: [{ item: 'ship it', evidence: '读了 README.md' }],
    falsify: [{ command: 'node --test' }],
  })
  assert.equal(await review.consume({
    turn: { reply: `通过\n\n\`\`\`json\n${verdictJson}\n\`\`\`` },
    memberId: 'verifier',
    turnId: 't2',
    room,
    calls: [{ name: 'Read', step: { target: 'README.md' } }],
  }), true)
  const verdict = store.messages.find(message => message.kind === 'verdict')
  assert.equal(verdict?.meta?.pass, true)
  assert.equal(verdict?.meta?.judgment?.source, 'json')
})

test('a text verdict acknowledges protected files in the same json as a tool verdict', async () => {
  const room = makeRoom({ verifiers: ['verifier'] })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '', changedFiles: ['package.json'] },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    updateTasks: () => {},
  })
  await review.request(0)
  const textOf = extra => `通过\n\n\`\`\`json\n${JSON.stringify({
    decision: 'PASS',
    reason: '好',
    outsideDiff: '无',
    coverage: [{ item: 'ship it', evidence: '读了改动文件' }],
    falsify: [{ command: 'node --test' }],
    ...extra,
  })}\n\`\`\``
  // 文本通道也一样要逐条确认受保护文件；不能因为没走工具就跳过。
  assert.equal(await review.consume({
    turn: { reply: textOf({}) },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [{ name: 'Read', step: { target: 'package.json' } }],
  }), true)
  assert.ok(!store.messages.some(message => message.kind === 'verdict'))
  assert.match(sent.at(-1).prompt, /package\.json/)
  assert.match(sent.at(-1).prompt, /protectedFiles/)
  assert.equal(await review.consume({
    turn: { reply: textOf({ protectedFiles: ['package.json'] }) },
    memberId: 'verifier',
    turnId: 't2',
    room,
    calls: [{ name: 'Read', step: { target: 'package.json' } }],
  }), true)
  assert.equal(store.messages.find(message => message.kind === 'verdict')?.meta?.pass, true)
})

test('a deliverable review is blind to the executor narrative by default', async () => {
  const room = makeRoom({ verifiers: ['verifier'] })
  const store = fakeStore(room)
  store.appendMessage('room-1', { kind: 'chat', authorId: 'executor', text: '我把实现改好了，测试也过了。' })
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: 'ok', diff: 'diff --git a/a b/a' },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt, options = {}) => { sent.push({ memberId, prompt, options }); return { messageId: 'm1' } },
    updateTasks: () => {},
  })
  await review.request(0)
  // 盲评是投递边界：复核信只进验收员自己的线程，群里的执行对话不会顺手进上下文。
  assert.equal(sent.at(-1).options.privateRoom, true)
  assert.match(sent.at(-1).prompt, /对抗复核/)
  assert.match(sent.at(-1).prompt, /先核对结果是否成立/)
  assert.match(sent.at(-1).prompt, /目标之外的重构/)
  assert.doesNotMatch(sent.at(-1).prompt, /证据摘要|进度：/)
})

test('a verdict cannot pass protected files without naming them', async () => {
  const room = makeRoom({ verifiers: ['verifier'] })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: {
      stage: 0,
      kind: 'result',
      diff: '',
      changedFiles: ['package.json'],
    },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    updateTasks: () => {},
  })
  await review.request(0)
  const call = input => ({ name: 'mcp__lodge_gate__submit_verdict', input: JSON.stringify(input) })
  assert.equal(await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [call({ decision: 'PASS', reason: '改好了', outsideDiff: '无', coverage: [{ item: 'ship it', evidence: '读了改动文件' }] }), proofCall],
  }), true)
  assert.ok(!store.messages.some(message => message.kind === 'verdict'))
  assert.match(sent.at(-1).prompt, /受保护文件/)
  assert.equal(await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't2',
    room,
    calls: [call({ decision: 'PASS', reason: '改好了', outsideDiff: '无', coverage: [{ item: 'ship it', evidence: '读了改动文件' }], protectedFiles: ['package.json'], falsify: [{ command: 'node --test' }] }), proofCall],
  }), true)
  const verdict = store.messages.find(message => message.kind === 'verdict')
  assert.equal(verdict?.meta?.pass, true)
})

test('a PASS is refused when the delivery carries no re-runnable proof', async () => {
  const room = makeRoom({ verifiers: ['verifier'] })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: { stage: 0, kind: 'result', diff: '', changedFiles: ['hello.txt'], proof: { status: 'missing' } },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    updateTasks: () => {},
  })
  await review.request(0)
  const call = input => ({ name: 'mcp__lodge_gate__submit_verdict', input: JSON.stringify(input) })
  assert.equal(await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [call({ decision: 'PASS', reason: '好', outsideDiff: '无', coverage: [{ item: 'ship it', evidence: '读了改动文件' }], falsify: [{ command: 'node --test' }] }), proofCall],
  }), true)
  // 证明不能重跑就不通过，而且直接退回执行官补证明：房间不等人点重试。
  const verdict = store.messages.find(message => message.kind === 'verdict')
  assert.equal(verdict.meta.pass, false)
  assert.match(verdict.text, /复核副本里没有跑绿/)
  assert.ok(store.messages.some(message => message.kind === 'rework'))
  assert.ok(sent.some(item => item.memberId === 'executor'))
})

test('a PASS must cover the stage deliverable before it counts', async () => {
  const room = makeRoom({ verifiers: ['verifier'] })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '', changedFiles: ['README.md'] },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    updateTasks: () => {},
  })
  await review.request(0)
  assert.match(sent[0].prompt, /通过必须逐条覆盖/)
  assert.match(sent[0].prompt, /ship it/)
  const call = coverage => ({
    name: 'mcp__lodge_gate__submit_verdict',
    input: JSON.stringify({ decision: 'PASS', reason: '好了', outsideDiff: '无', coverage }),
  })
  assert.equal(await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [call([{ item: '别的要求', evidence: '读了 README.md' }]), proofCall],
  }), true)
  assert.ok(!store.messages.some(message => message.kind === 'verdict'))
  assert.match(sent.at(-1).prompt, /ship it/)
  assert.equal(await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't2',
    room,
    calls: [call([{ item: '别的要求', evidence: '读了 README.md' }]), proofCall],
  }), true)
  assert.ok(!store.messages.some(message => message.kind === 'verdict'))
  assert.ok(store.messages.some(message => (
    message.kind === 'system' && /没有逐条覆盖/.test(message.text ?? '')
  )))
  // 交不出有效判定也是一次“复核结束”：说清没结论，别让它停在没人管的状态。
  const finished = store.messages.find(message => message.meta?.kind === 'review_timeout')
  assert.equal(finished?.meta?.reason, 'invalid')
  assert.match(finished?.text ?? '', /没有拿到有效结论/)
})

test('a verdict the gate refused is re-asked in the gate’s own words, not as a coverage miss', async () => {
  const room = makeRoom({ verifiers: ['verifier'] })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: { stage: 0, kind: 'result', diff: '', changedFiles: ['README.md'] },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    updateTasks: () => {},
  })
  await review.request(0)
  const refusal = JSON.stringify({
    isError: true,
    content: [{ type: 'text', text: 'PASS 要写一条 diff 之外的风险；没有就写「无」。' }],
  })
  const refusedCall = {
    name: 'mcp__lodge_gate__submit_verdict',
    input: JSON.stringify({
      decision: 'PASS',
      reason: '好了',
      coverage: [{ item: 'ship it', evidence: '读了 README.md' }],
    }),
    ok: false,
    output: refusal,
  }
  const turn = { reply: '**通过** 三个文件都在仓库根，跑通了。' }
  assert.equal(await review.consume({
    turn, memberId: 'verifier', turnId: 't1', room, calls: [refusedCall, proofCall],
  }), true)
  // 被拒的提交不算判定，也不能掉进“文字判定 → 覆盖表空 → 覆盖规则作废”的坑里；先把工具原话交回去。
  assert.ok(!store.messages.some(message => message.kind === 'verdict'))
  assert.match(sent.at(-1).prompt, /diff 之外/)
  assert.match(sent.at(-1).prompt, /不要改用文字判定/)
  assert.equal(await review.consume({
    turn, memberId: 'verifier', turnId: 't2', room, calls: [refusedCall, proofCall],
  }), true)
  assert.ok(!store.messages.some(message => message.kind === 'verdict'))
  assert.match(sent.at(-1).prompt, /diff 之外/)
  // 两次重交都还被拒：这一轮作废。
  assert.equal(await review.consume({
    turn, memberId: 'verifier', turnId: 't3', room, calls: [refusedCall, proofCall],
  }), true)
  assert.ok(!store.messages.some(message => message.kind === 'verdict'))
  const system = store.messages.filter(message => message.kind === 'system')
  assert.ok(system.some(message => /被工具拒了/.test(message.text ?? '')))
  // 这一拍照样是“复核结束”，但原因写的是工具拒收，不是“没有逐条覆盖”。
  const finished = store.messages.find(message => message.meta?.kind === 'review_timeout')
  assert.equal(finished?.meta?.reason, 'invalid')
  assert.ok(!system.some(message => /没有逐条覆盖/.test(message.text ?? '')))
})

test('a PASS without reading a file or running a check is sent back once', async () => {
  const room = makeRoom({ verifiers: ['verifier'] })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: { stage: 0, kind: 'result', diff: '', changedFiles: ['README.md'] },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    updateTasks: () => {},
  })
  await review.request(0)
  const call = {
    name: 'mcp__lodge_gate__submit_verdict',
    input: JSON.stringify({
      decision: 'PASS',
      reason: '好了',
      outsideDiff: '无',
      coverage: [{ item: 'ship it', evidence: '读了改动文件' }],
      falsify: [{ command: 'node --test' }],
    }),
  }
  assert.equal(await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [call],
  }), true)
  assert.ok(!store.messages.some(message => message.kind === 'verdict'))
  assert.match(sent.at(-1).prompt, /亲手验过/)
  assert.equal(await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't2',
    room,
    calls: [call, { name: 'Read', step: { target: 'README.md' } }],
  }), true)
  assert.equal(store.messages.find(message => message.kind === 'verdict')?.meta?.pass, true)
})

test('a preserve stage accepts a falsify that is green before and after', async () => {
  registerWorkspaceProvider('test-preserve-green', {
    capabilities: () => ({}),
    isolatedCopy: ({ ref }) => ({ path: `/base-${ref}` }),
    removeIsolatedCopy: () => {},
  })
  const room = makeRoom({
    verifiers: ['verifier'],
    workspace: { provider: 'test-preserve-green' },
    repoPath: '/repo',
    worktrees: { verifier: '/verifier' },
    stageBases: { 0: 'base1' },
  })
  room.stages[0].behavior = 'preserve'
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt, options = {}) => {
      sent.push({ memberId, prompt, options })
      return { messageId: `m${sent.length}` }
    },
  })
  await review.request(0)
  const call = input => ({ name: 'mcp__lodge_gate__submit_verdict', input: JSON.stringify(input) })
  assert.equal(await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [call({ decision: 'PASS', reason: '行为没变', outsideDiff: '无', coverage: [{ item: 'ship it', evidence: '跑了旧的行为检查' }], falsify: [{ command: 'node --test' }] }), proofCall],
  }), true)
  assert.equal(store.messages.find(message => message.kind === 'verdict')?.meta?.pass, true)
})

test('a preserve stage records a falsify that is already red before the change', async () => {
  registerWorkspaceProvider('test-preserve-red', {
    capabilities: () => ({}),
    isolatedCopy: ({ ref }) => ({ path: `/base-${ref}` }),
    removeIsolatedCopy: () => {},
  })
  const room = makeRoom({
    verifiers: ['verifier'],
    workspace: { provider: 'test-preserve-red' },
    repoPath: '/repo',
    worktrees: { verifier: '/verifier' },
    stageBases: { 0: 'base1' },
  })
  room.stages[0].behavior = 'preserve'
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: ({ cwd }) => ({ status: String(cwd).startsWith('/base-') ? 'failed' : 'passed', exit: 1 }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt, options = {}) => {
      sent.push({ memberId, prompt, options })
      return { messageId: `m${sent.length}` }
    },
  })
  await review.request(0)
  const call = input => ({ name: 'mcp__lodge_gate__submit_verdict', input: JSON.stringify(input) })
  assert.equal(await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [call({ decision: 'PASS', reason: '行为没变', outsideDiff: '无', coverage: [{ item: 'ship it', evidence: '跑了旧的行为检查' }], falsify: [{ command: 'node --test' }] }), proofCall],
  }), true)
  // 改动前就红只说明这条命令不区分改前改后（也可能是命令写错了），不是平台该否掉的能力：
  // 判定照收，改前的退出码记进证据，让验收员和人自己看。
  const verdict = store.messages.find(message => message.kind === 'verdict')
  assert.equal(verdict?.meta?.pass, true)
  assert.equal(verdict?.meta?.judgment?.falsifyRuns?.[0]?.run?.status, 'passed')
  assert.equal(verdict?.meta?.judgment?.falsifyRuns?.[0]?.base?.status, 'failed')
})

test('review request and verdict consumption update the round without crossing turns', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: 'm2' }
    },
    updateTasks: () => {},
  })
  await review.request(0)
  assert.equal(review.isBusy(), true)
  assert.equal(sent[0].memberId, 'verifier')
  assert.match(sent[0].prompt, /房间目标（整轮方向/)
  assert.match(sent[0].prompt, /硬要求/)
  assert.match(sent[0].prompt, /要求原文的标准/)
  const reply = [
    'PASS 符合目标',
    '```json',
    '{"reason":"符合目标","outsideDiff":"无","coverage":[{"item":"ship it","evidence":"读了改动文件"}],"falsify":[{"command":"node --test"}]}',
    '```',
  ].join('\n')
  assert.equal(await review.consume({ turn: { reply }, memberId: 'verifier', turnId: 't1', room, calls: [proofCall] }), true)
  assert.equal(review.isBusy(), false)
  assert.ok(store.messages.some(message => message.kind === 'verdict' && message.meta.pass === true))
  assert.ok(store.messages.some(message => /全部验收员通过/.test(message.text ?? '')))
})

test('a gate tool call supplies the verdict without parsing the reply', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
  })
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: 'm2' }),
    updateTasks: () => {},
  })
  await review.request(0)
  const calls = [{
    name: 'mcp__lodge_gate__submit_verdict',
    input: JSON.stringify({
      decision: 'REJECT',
      reason: '缺少日志',
      findings: [{ title: '没有运行记录', severity: 'major', check: 'npm test 会因为没有日志失败' }],
    }),
  }]
  assert.equal(await review.consume({
    turn: { reply: '已提交' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls,
  }), true)
  const verdict = store.messages.find(message => message.kind === 'verdict')
  assert.equal(verdict.meta.pass, false)
  assert.equal(verdict.meta.judgment.source, 'gate')
  assert.equal(verdict.meta.reason, '缺少日志')
  assert.equal(verdict.text, '缺少日志')
  assert.equal(verdict.meta.judgment.findings[0].title, '没有运行记录')
})

test('critique review is blind to the execution conversation', async () => {
  const room = makeRoom({ verifiers: ['verifier'], orchestration: 'critique' })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: 'm2' }
    },
    updateTasks: () => {},
  })
  await review.request(0)
  assert.match(sent[0].prompt, /对抗复核：只依据本轮结果/)
  assert.doesNotMatch(sent[0].prompt, /阶段进展/)
})

test('new evidence restarts an in-flight review and ignores the stale verdict', async () => {
  const room = makeRoom({ verifiers: ['verifier'] })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', diff: 'old' },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    updateTasks: () => {},
  })
  await review.request(0)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', diff: 'new' },
  })
  await review.request(0)
  assert.equal(sent.length, 2)
  assert.equal(review.isBusy(), true)
  assert.equal(await review.consume({ turn: { reply: 'REJECT old' }, memberId: 'verifier', turnId: 't-old', room }), false)
  const pass = [
    'PASS new',
    '```json',
    '{"reason":"新结果符合","outsideDiff":"无","coverage":[{"item":"ship it","evidence":"读了新改动"}],"falsify":[{"command":"node --test"}]}',
    '```',
  ].join('\n')
  assert.equal(await review.consume({ turn: { reply: pass }, memberId: 'verifier', turnId: 't-new', room, calls: [proofCall] }), true)
  assert.equal(store.messages.some(message => message.kind === 'verdict' && message.meta.pass === true), true)
})

test('a verifier reject keeps the stage open and hands it back to the executor', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
    leadMemberId: 'planner',
    members: [
      { "id": "planner", "role": "lead", "roleKind": "planner", body: {"kind":"base","name":"Planner"} },
      { "id": "executor", "role": "worker", "roleKind": "executor", body: {"kind":"base","name":"Exec"} },
      { "id": "verifier", "role": "verifier", "roleKind": "verifier", body: {"kind":"base","name":"Verifier"} },
    ],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    updateTasks: () => {},
  })
  await review.request(0)
  assert.equal(await review.consume({ turn: { reply: 'REJECT\n证据不足' }, memberId: 'verifier', turnId: 't1', room }), true)
  assert.equal(room.stages[0].state, 'active')
  const executor = sent.find(item => item.memberId === 'executor')
  assert.ok(executor)
  assert.match(executor.prompt, /证据不足/)
  assert.match(executor.prompt, /lodge-internal/)
  assert.equal(sent.some(item => item.memberId === 'planner'), false)
  assert.ok(store.messages.some(message => message.kind === 'rework' && message.meta?.stage === 0))
})

test('a review the quorum no longer needs is closed instead of left hanging', async () => {
  // 真房：两位验收员，一位否掉就够了；另一位还挂着的复核交接必须一起收口，
  // 否则整轮到最后一格永远“还有交接没有收口”。
  const room = makeRoom({
    verifiers: ['verifier', 'verifier-2'],
    leadMemberId: 'planner',
    members: [
      { id: 'planner', role: 'lead', roleKind: 'planner', body: { kind: 'base', name: 'Planner' } },
      { id: 'executor', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
      { id: 'verifier', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Verifier' } },
      { id: 'verifier-2', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Verifier Two' } },
    ],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
  })
  const sendToMember = async (memberId, prompt) => ({ messageId: `m-${memberId}-${prompt.length}` })
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember,
    handoff: createHandoff({ store, roomId: 'room-1', sendToMember, emit: () => {} }),
    updateTasks: () => {},
  })
  await review.request(0)
  const openReviews = () => store.readAssignments('room-1')
    .filter(item => item.reason === 'review')
    .filter(item => !['passed', 'rejected', 'failed', 'cancelled'].includes(item.status))
  assert.equal(openReviews().length, 2)
  await review.consume({ turn: { reply: 'REJECT\n证据不足' }, memberId: 'verifier', turnId: 't1', room })
  // 退回会给执行官派一条新的返工交接；复核这一侧必须都收口。
  assert.deepEqual(openReviews(), [])
})

test('auto delivery closes the round when the verifier passes', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
    autoDeliver: true,
    leadMemberId: 'planner',
    members: [
      { "id": "planner", "role": "lead", "roleKind": "planner", body: {"kind":"base","name":"Planner"} },
      { "id": "executor", "role": "worker", "roleKind": "executor", body: {"kind":"base","name":"Exec"} },
      { "id": "verifier", "role": "verifier", "roleKind": "verifier", body: {"kind":"base","name":"Verifier"} },
    ],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
  })
  const sent = []
  const advanced = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    advanceStage: async (_roomId, index, options) => {
      advanced.push({ index, options })
      return { ok: true }
    },
  })
  await review.request(0)
  const calls = [{
    name: 'mcp__lodge_gate__submit_verdict',
    input: JSON.stringify({ decision: 'PASS', reason: '达标', outsideDiff: '无', coverage: [{ item: 'ship it', evidence: '读了改动文件' }], falsify: [{ command: 'node --test' }] }),
  }, proofCall]
  assert.equal(await review.consume({ turn: { reply: '已提交' }, memberId: 'verifier', turnId: 't1', room, calls }), true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(advanced, [{ index: 0, options: { by: 'system', auto: true } }])
  assert.equal(sent.some(item => item.memberId === 'planner'), false)
})

test('a promise round delivers without the room-wide auto-deliver switch', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
    // 房间本身不自动交付；这一轮是承诺开的，轮次自己带标记。
    workRound: { autoDeliver: true },
    leadMemberId: 'planner',
    members: [
      { "id": "planner", "role": "lead", "roleKind": "planner", body: {"kind":"base","name":"Planner"} },
      { "id": "executor", "role": "worker", "roleKind": "executor", body: {"kind":"base","name":"Exec"} },
      { "id": "verifier", "role": "verifier", "roleKind": "verifier", body: {"kind":"base","name":"Verifier"} },
    ],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
  })
  const sent = []
  const advanced = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    advanceStage: async (_roomId, index, options) => {
      advanced.push({ index, options })
      return { ok: true }
    },
  })
  await review.request(0)
  const calls = [{
    name: 'mcp__lodge_gate__submit_verdict',
    input: JSON.stringify({ decision: 'PASS', reason: '达标', outsideDiff: '无', coverage: [{ item: 'ship it', evidence: '读了改动文件' }], falsify: [{ command: 'node --test' }] }),
  }, proofCall]
  assert.equal(await review.consume({ turn: { reply: '已提交' }, memberId: 'verifier', turnId: 't1', room, calls }), true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(advanced, [{ index: 0, options: { by: 'system', auto: true } }])
})

test('a text verdict follows the same PASS rules instead of being waived', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
    autoDeliver: true,
    leadMemberId: 'planner',
    members: [
      { "id": "planner", "role": "lead", "roleKind": "planner", body: {"kind":"base","name":"Planner"} },
      { "id": "executor", "role": "worker", "roleKind": "executor", body: {"kind":"base","name":"Exec"} },
      { "id": "verifier", "role": "verifier", "roleKind": "verifier", body: {"kind":"base","name":"Verifier"} },
    ],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
  })
  const sent = []
  const advanced = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    advanceStage: async (_roomId, index, options) => {
      advanced.push({ index, options })
      return { ok: true }
    },
  })
  await review.request(0)
  const reply = [
    'PASS 达标',
    '```json',
    '{"reason":"达标","outsideDiff":"无","coverage":[{"item":"ship it","evidence":"读了改动文件"}]}',
    '```',
  ].join('\n')
  assert.equal(await review.consume({ turn: { reply }, memberId: 'verifier', turnId: 't1', room, calls: [proofCall] }), true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(advanced.length, 0)
  // 文本判定少了反例，和工具判定一样被退回重问，不因为换了入口就放行。
  assert.match(sent.at(-1).prompt, /反例/)
  const complete = [
    'PASS 达标',
    '```json',
    '{"reason":"达标","outsideDiff":"无","coverage":[{"item":"ship it","evidence":"读了改动文件"}],"falsify":[{"command":"node --test"}]}',
    '```',
  ].join('\n')
  assert.equal(await review.consume({ turn: { reply: complete }, memberId: 'verifier', turnId: 't2', room, calls: [proofCall] }), true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(advanced, [{ index: 0, options: { by: 'system', auto: true } }])
})

test('a verifier turn that dies expires the review instead of hanging the room', async () => {
  const room = makeRoom({
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-plan', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
      { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-ver', name: 'Verifier' } },
    ],
    workers: ['executor'],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
  })
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: 'm1' }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  await turns.requestReview(0)
  assert.equal(turns.busyReview(), true)
  await turns.captureTurn({
    reply: '',
    turnId: 't-ver-dies',
    toolCalls: 2,
    stopReason: 'failed',
  }, 'bot-ver')
  // 重启后基座会重放同一个回合：seed 之后不能再记一次。
  turns.seed(store.messages)
  await turns.captureTurn({ reply: '', turnId: 't-ver-dies', toolCalls: 2, stopReason: 'failed' }, 'bot-ver')
  assert.equal(store.messages.filter(message => message.meta?.kind === 'turn_stopped').length, 1)
  // 复核当场作废并说清原因，不让人等满十分钟的超时。
  assert.equal(turns.busyReview(), false)
  assert.ok(store.messages.some(message => message.meta?.kind === 'review_timeout'))
  assert.ok(store.messages.some(message => /没有跑完/.test(message.text ?? '')))
  assert.ok(!store.messages.some(message => message.kind === 'verdict'))
})

test('the pipeline tail says it already sent the result to review', async () => {
  registerWorkspaceProvider('test-integration-single', {
    capabilities: () => ({ merge: true, candidate: false }),
    integrate: () => ({ ok: true }),
    head: () => 'head-1',
    rangeChanges: async () => ({ diff: '', files: [], manifest: [] }),
  })
  const room = makeRoom({
    workspace: { provider: 'test-integration-single' },
    repoPath: '/repo',
    sourceRepo: '/src',
    branches: { executor: 'crew/room/executor' },
    worktrees: { executor: '/wt/executor' },
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', head: 'head-1', candidate: 'head-1' },
  })
  let reviews = 0
  const integrator = createStageIntegrator({
    store,
    roomId: 'room-1',
    emit: () => {},
    markProgress: () => {},
    requestReview: async () => { reviews += 1 },
    run: async () => ({ exit: 0 }),
  })
  await integrator.integrate({ stageIndex: 0, workers: ['executor'], base: 'head-0', turnId: 't1', alreadyReviewed: true })
  assert.equal(reviews, 0)
  assert.equal(store.messages.filter(message => message.kind === 'evidence' && message.meta?.kind === 'result').length, 1)
})

test('a parallel stage reduced to one worker still asks for a review', async () => {
  // 2026-11-28 真房：并行阶段一位执行官失败，只剩一位；旧实现拿“只剩一位”当“回合采集已经送审”，
  // 而并行路径从不送审——复核就这样被吞掉，房间停在 active。
  registerWorkspaceProvider('test-integration-parallel-left', {
    capabilities: () => ({ merge: true, candidate: false }),
    integrate: () => ({ ok: true }),
    head: () => 'head-1',
    rangeChanges: async () => ({ diff: '', files: [], manifest: [] }),
  })
  const room = makeRoom({
    workspace: { provider: 'test-integration-parallel-left' },
    repoPath: '/repo',
    sourceRepo: '/src',
    branches: { executor: 'crew/room/executor' },
    worktrees: { executor: '/wt/executor' },
  })
  const store = fakeStore(room)
  // 这一位执行官自己的回合采集已经写过证据，但并行路径不会送审。
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', head: 'head-1', candidate: 'head-1' },
  })
  let reviews = 0
  const integrator = createStageIntegrator({
    store,
    roomId: 'room-1',
    emit: () => {},
    markProgress: () => {},
    requestReview: async () => { reviews += 1 },
    run: async () => ({ exit: 0 }),
  })
  await integrator.integrate({ stageIndex: 0, workers: ['executor'], base: 'head-0', turnId: 't1' })
  assert.equal(reviews, 1, '只剩一位执行官的并行结果也必须送审')
  assert.equal(
    store.messages.filter(message => message.kind === 'evidence' && message.meta?.kind === 'result').length,
    2,
    '集成后的结果写第二份证据',
  )
})


test('one valid PASS and one invalid verdict is not a rejection of the work', async () => {
  const room = makeRoom({
    verifiers: ['verifier', 'verifier-2'],
    members: [
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
      { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-ver', name: 'Verifier' } },
      { id: 'verifier-2', name: '验收员乙', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-ver-2', name: 'Verifier 2' } },
    ],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: { stage: 0, kind: 'result', diff: '', changedFiles: ['README.md'] },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    updateTasks: () => {},
  })
  await review.request(0)
  const call = { name: 'mcp__lodge_gate__submit_verdict', input: JSON.stringify({ decision: 'PASS', reason: '好了', outsideDiff: '无', coverage: [{ item: '别的要求', evidence: '读了 README.md' }] }) }
  // 甲 交了一个没覆盖要求的 PASS：会被催一次，再犯就作废。
  await review.consume({ turn: { reply: '' }, memberId: 'verifier', turnId: 't1', room, calls: [call, proofCall] })
  await review.consume({ turn: { reply: '' }, memberId: 'verifier', turnId: 't2', room, calls: [call, proofCall] })
  // 甲 这一票已经被作废：说清是“没拿到有效结论”，不是退回。
  // 乙 这次给了有效的 PASS，但只有一票；这一轮没有“不通过”，不能把工作退回。
  const okCoverage = [{ item: 'ship it', evidence: '读了 README.md' }]
  await review.consume({
    turn: { reply: '' },
    memberId: 'verifier-2',
    turnId: 't3',
    room,
    calls: [{
      name: 'mcp__lodge_gate__submit_verdict',
      input: JSON.stringify({ decision: 'PASS', reason: '好了', outsideDiff: '无', coverage: okCoverage, falsify: [{ command: 'node --test' }] }),
    }, proofCall],
  })
  assert.ok(!store.messages.some(message => /验收退回了第/.test(message.text ?? '')), '没有人判不通过，就不该说退回')
  assert.ok(!store.messages.some(message => message.kind === 'rework'))
  assert.ok(store.events.some(event => event.type === 'review.incomplete'))
})
