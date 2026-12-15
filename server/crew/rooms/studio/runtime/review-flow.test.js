import assert from 'node:assert/strict'
import { judgmentOf } from '../../../../../shared/judgment.js'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { mock } from 'node:test'
import { parseVerdict, proofCall, makeRoom, fakeStore } from './live-turn-fixtures.test.js'
import { createHandoff } from '../delivery/handoff.js'
import { createStageIntegrator } from '../delivery/integration.js'
import { createReviewCoordinator } from './review.js'
import { taskPackageOf } from '../../../task-package.js'
import { createLiveTurns } from './turns.js'
import { deliverableStageIndex, parsePlannerDecision } from './turn-utils.js'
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

test('a review refreshes room capabilities before writing its gate context', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
    render: { svg: false, html: false, raster: false },
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
  })
  let refreshed = 0
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: 'm1' }),
    refreshCapabilities: async current => {
      refreshed += 1
      return { ...current, render: { svg: true, html: true, raster: true } }
    },
  })
  await review.request(0)
  assert.equal(refreshed, 1)
  const context = JSON.parse(readFileSync(join(room.worktrees.verifier, '.crew', 'gate-context.json'), 'utf8'))
  assert.deepEqual(context.environment.capabilities.render, {
    svg: 'available',
    html: 'available',
    raster: 'available',
  })
  assert.ok(context.environment.checkedAt > 0)
})

test('a visual evidence review goes to every verifier; image capability no longer filters', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-review-vision-'))
  const dir = id => {
    const path = join(root, id)
    mkdirSync(path, { recursive: true })
    return path
  }
  const visualStage = {
    title: 'impl',
    kind: 'deliverable',
    state: 'active',
    deliverable: '鸟图完整',
    clauseIds: ['out'],
    packages: [{ title: '修图', files: ['assets/bird.png'], clauseIds: ['out'] }],
  }
  const room = makeRoom({
    goal: '把鸟图修好',
    stages: [visualStage],
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
      { id: 'verifier', name: '验收甲', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Blind', capabilities: { images: false, imagesChecked: true } } },
      { id: 'verifier-2', name: '验收乙', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Eyes', capabilities: { images: true, imagesChecked: true } } },
    ],
    verifiers: ['verifier', 'verifier-2'],
    // 认领催问已经用掉，不在这里再打断；测的是复核入口会不会按图片能力挑人。
    claimNudges: { 0: 1 },
    worktrees: { executor: dir('executor'), verifier: dir('verifier'), 'verifier-2': dir('verifier-2') },
    plan: {
      contract: {
        outcomes: [{
          id: 'out',
          statement: '鸟图修好了',
          observable: '鸟完整',
          acceptance: { kind: 'evidence', visual: true, examples: [{ input: '看 assets/bird.png', expect: '鸟完整' }] },
        }],
      },
      stages: [visualStage],
    },
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', { kind: 'evidence', meta: { stage: 0, kind: 'result', resultText: '', diff: '' } })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async memberId => {
      sent.push(memberId)
      return { messageId: `m${sent.length}` }
    },
  })
  await review.request(0)
  // 验收员只判文字、检查和客观事实；能不能看图不再筛人，盲验收员也进这一拍。
  assert.deepEqual([...sent].sort(), ['verifier', 'verifier-2'])
  assert.deepEqual([...(room.stages[0].reviewers ?? [])].sort(), ['verifier', 'verifier-2'])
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
  const projection = store.events.find(event => (
    event.type === 'handoff.recorded' && event.payload.reason === 'review'
  ))
  assert.match(projection.payload.text, /@验收员 第 1 步「impl」结果好了，请复核/)
  // 交接只落事件，不再写一条 system message。
  assert.equal(store.messages.some(message => message.meta?.kind === 'handoff'), false)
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

test('the verifier sees the self-check proof receipt, not a second copy in evidence', async () => {
  const room = makeRoom({ verifiers: ['verifier'] })
  const store = fakeStore(room)
  const evidence = store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: { stage: 0, kind: 'result', diff: '', changedFiles: [] },
  })
  store.events.push({
    id: 'ev-receipt',
    type: 'check.receipt',
    at: 1,
    roundId: 'round-1',
    payload: {
      id: 'cr-1',
      deliveryId: evidence.id,
      phase: 'self-check',
      origin: 'delivered',
      clauseIds: [],
      kind: 'command',
      command: 'node verify.mjs',
      status: 'passed',
      baselineStatus: 'failed',
      output: 'all green',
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
  })
  await review.request(0)
  const prompt = sent.find(item => item.memberId === 'verifier')?.prompt ?? ''
  assert.match(prompt, /平台执行了执行官交回的证明/)
  assert.match(prompt, /入口：node verify\.mjs/)
  assert.match(prompt, /all green/)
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
  const evidence = store.appendMessage('room-1', {
    authorId: 'executor',
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', diff: '', changedFiles: ['hello.txt'] },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: ({ command }) => (String(command).includes('rm -rf hello.txt')
      ? { status: 'failed', exit: 2, output: 'sh: unexpected EOF while looking for matching quote' }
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
  // 只给退出码会让验收员去猜原因（真房猜成“引号被吃掉了”），原始输出一起给。
  assert.match(sent.at(-1).prompt, /unexpected EOF/)
  // 第二次仍然红：按平台跑出来的事实拒收。
  assert.equal(await submit('t2'), true)
  const verdict = store.messages.find(message => message.kind === 'verdict')
  assert.equal(verdict?.meta?.pass, false)
  assert.equal(verdict?.meta?.judgment?.platformRejected, 'falsify')
  assert.match(verdict?.text ?? '', /反例在交付上跑红/)
  // 反例命令也留收据；falsifyRuns 只带 receiptId 和结果，完整输出在收据里。
  const receipts = store.events.filter(event => (
    event.type === 'check.receipt' && event.payload.origin === 'verifier'
  ))
  assert.ok(receipts.length >= 2)
  for (const receipt of receipts) assert.equal(receipt.payload.deliveryId, evidence.id)
  const runs = verdict.meta.judgment.falsifyRuns
  assert.ok(runs.length > 0)
  assert.ok(runs.every(item => typeof item.run.receiptId === 'string'))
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

test('a counterexample the platform could not run is not blamed on the verifier', async () => {
  // 真房：/api/sandbox/run 403「工作目录不在声明范围内」——平台的副本不在它自己允许的根下。
  // 以前这会被读成“命令没跑完”，催验收员换命令，白跑一整轮；现在只记平台事实，不催、不退回。
  const room = makeRoom({ verifiers: ['verifier'] })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    authorId: 'executor',
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', diff: '', changedFiles: ['hello.txt'] },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({
      status: 'error',
      exit: null,
      output: '执行端口不可用：base 403 /api/sandbox/run: {"error":"工作目录不在声明范围内"}',
    }),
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
  await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [call({
      decision: 'PASS',
      reason: '我看行',
      outsideDiff: '无',
      coverage: [{ item: 'ship it', evidence: '读了改动文件' }],
      falsify: [{ command: 'node --test' }],
    }), proofCall],
  })
  const verdict = store.messages.find(message => message.kind === 'verdict')
  assert.equal(verdict?.meta?.pass, true)
  assert.equal(verdict?.meta?.judgment?.falsifyUnverified, true)
  assert.match(verdict?.meta?.judgment?.falsifyPlatformError ?? '', /执行端口不可用/)
  // 没有再给验收员发“换一条命令”的催问。
  assert.equal(sent.filter(item => /没有在时限内跑完|换一条能在时限内跑完/.test(item.prompt)).length, 0)
})

test('a counterexample that builds both states itself is recorded, not rejected', async () => {
  // 真房：验收员的命令自己 git archive 旧版本再补上新检查，两边都绿是对的。
  // 平台只认“在交付上跑红”这个事实；这条命令够不够狠是验收员的判断，记进证据给人看。
  registerWorkspaceProvider('test-both-green', {
    capabilities: () => ({ vcs: 'git' }),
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

test('a review does not time out on its own; it only nudges a silent verifier', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  try {
    const room = makeRoom({ verifiers: ['verifier'] })
    const store = fakeStore(room)
    store.appendMessage('room-1', {
      kind: 'evidence',
      meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
    })
    const interrupted = []
    const review = createReviewCoordinator({
      runCommand: () => ({ status: 'passed' }),
      store,
      roomId: 'room-1',
      emit: () => {},
      sendToMember: async () => ({ messageId: 'm1' }),
      updateTasks: () => {},
      interrupt: async memberId => { interrupted.push(memberId) },
    })
    await review.request(0)
    // 验收员还在跑命令：90 秒里有动静，不打断。
    store.appendMessage('room-1', {
      kind: 'activity',
      authorId: 'verifier',
      text: 'bash',
      ts: Date.now() + 60_000,
    })
    mock.timers.tick(90_000)
    assert.deepEqual(interrupted, [], '有动静时不打断')
    assert.ok(!store.messages.some(message => message.meta?.kind === 'review_timeout'), '复核不自己超时')
  } finally {
    mock.timers.reset()
  }
})

test('review does not interrupt a quiet verifier; the supervisor owns liveness', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  try {
    const room = makeRoom({ verifiers: ['verifier'] })
    const store = fakeStore(room)
    store.appendMessage('room-1', { kind: 'evidence', meta: { stage: 0, kind: 'result', resultText: '', diff: '' } })
    const review = createReviewCoordinator({
      runCommand: () => ({ status: 'passed' }), store, roomId: 'room-1', emit: () => {},
      sendToMember: async () => ({ messageId: 'm1' }), updateTasks: () => {},
    })
    await review.request(0)
    mock.timers.tick(3 * 60_000)
    assert.ok(!store.messages.some(message => message.meta?.kind === 'review_timeout'), '复核自己不再判停')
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
  assert.match(sent.at(-1).prompt, /复核：以本轮结果/)
  assert.match(sent.at(-1).prompt, /执行对话不提供/)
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
  assert.match(sent[0].prompt, /在 coverage 里逐条给结论/)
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
  // 第一次只补正文没用：平台再催一次，第二次仍不补才作废。
  assert.ok(!store.messages.some(message => message.kind === 'verdict'))
  assert.equal(await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't3',
    room,
    calls: [call([{ item: '别的要求', evidence: '读了 README.md' }]), proofCall],
  }), true)
  assert.ok(!store.messages.some(message => message.kind === 'verdict'))
  // 交不出有效判定也是一次“复核结束”：说清没结论，别让它停在没人管的状态。
  // 具体怎么结束的写在收据的“经过”里，不再单独占一行。
  const finished = store.messages.find(message => message.meta?.kind === 'review_timeout')
  assert.equal(finished?.meta?.reason, 'invalid')
  assert.match(finished?.text ?? '', /没有拿到有效结论/)
  assert.ok(finished?.meta?.attempts.some(attempt => /没有逐条覆盖/.test(attempt.text ?? '')))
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
  // 这一拍照样是“复核结束”，但原因写的是工具拒收，不是“没有逐条覆盖”；
  // 原话收在收据的经过里。
  const finished = store.messages.find(message => message.meta?.kind === 'review_timeout')
  assert.equal(finished?.meta?.reason, 'invalid')
  assert.ok(finished?.meta?.attempts.some(attempt => /被工具拒了/.test(attempt.text ?? '')))
  assert.ok(!(finished?.meta?.attempts ?? []).some(attempt => /没有逐条覆盖/.test(attempt.text ?? '')))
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
    capabilities: () => ({ vcs: 'git' }),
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
    capabilities: () => ({ vcs: 'git' }),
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
  assert.match(sent[0].prompt, /这一步的交付物/)
  assert.match(sent[0].prompt, /如果工具列表里有 submit_verdict/)
  const reply = [
    'PASS 符合目标',
    '```json',
    '{"reason":"符合目标","outsideDiff":"无","coverage":[{"item":"ship it","evidence":"读了改动文件"}],"falsify":[{"command":"node --test"}]}',
    '```',
  ].join('\n')
  assert.equal(await review.consume({ turn: { reply }, memberId: 'verifier', turnId: 't1', room, calls: [proofCall] }), true)
  assert.equal(review.isBusy(), false)
  assert.ok(store.messages.some(message => message.kind === 'verdict' && message.meta.pass === true))
  assert.ok(store.events.some(event => (
    event.type === 'handoff.recorded' && /全部验收员通过/.test(event.payload.text ?? '')
  )))
  assert.equal(store.messages.some(message => /全部验收员通过/.test(message.text ?? '')), false)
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

test('a fresh verifier turn after the review was dropped is accepted', async () => {
  // 真房：复核被放下后重新请求同一位验收员，新回合因为上一拍的 stale 标记被当成迟到者吞掉。
  const room = makeRoom({ verifiers: ['verifier'] })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', diff: 'same' },
  })
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: 'm1' }),
  })
  await review.request(0)
  assert.equal(review.isBusy(), true)
  assert.equal(review.drop(), true)
  assert.equal(review.isBusy(), false)
  await review.request(0)
  assert.equal(review.isBusy(), true)
  const pass = [
    'PASS new',
    '```json',
    '{"reason":"符合","outsideDiff":"无","coverage":[{"item":"ship it","evidence":"读了改动"}],"falsify":[{"command":"node --test"}]}',
    '```',
  ].join('\n')
  assert.equal(await review.consume({
    turn: { reply: pass, startedAt: Date.now() + 60_000 },
    memberId: 'verifier',
    turnId: 't-fresh',
    room,
    calls: [proofCall],
  }), true)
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
    .filter(item => item.closedAt == null)
  assert.equal(openReviews().length, 2)
  await review.consume({ turn: { reply: 'REJECT\n证据不足' }, memberId: 'verifier', turnId: 't1', room })
  // 退回会给执行官派一条新的返工交接；复核这一侧必须都收口。
  assert.deepEqual(openReviews(), [])
})

test('an intermediate pass hands the result from the verifier to the planner', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
    leadMemberId: 'planner',
    stages: [
      { title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it' },
      { title: 'tests', kind: 'deliverable', state: 'pending', deliverable: 'cover it' },
    ],
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
      { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Verifier' } },
    ],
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
    sendToMember: async (memberId, prompt) => ({ messageId: `${memberId}:${prompt.length}` }),
    advanceStage: async () => ({ ok: true }),
  })
  await review.request(0)
  await review.consume({
    turn: { reply: '已提交' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [{
      name: 'mcp__lodge_gate__submit_verdict',
      input: JSON.stringify({ decision: 'PASS', reason: '达标', outsideDiff: '无', coverage: [{ item: 'ship it', evidence: '读了改动文件' }], falsify: [{ command: 'node --test' }] }),
    }, proofCall],
  })
  await new Promise(resolve => setImmediate(resolve))
  const handoff = store.events.find(event => (
    event.type === 'handoff.recorded'
    && event.payload.from === 'verifier'
    && Array.isArray(event.payload.to)
    && event.payload.to.includes('planner')
  ))
  assert.ok(handoff)
  assert.match(handoff.payload.text, /@规划师/)
  assert.match(handoff.payload.text, /验收通过/)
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
  await new Promise(resolve => setImmediate(resolve))
  // 第一次没跑完：平台先自己重发这一拍，房间不算停，也不给人一张卡。
  assert.equal(turns.busyReview(), true)
  assert.ok(!store.messages.some(message => message.meta?.kind === 'review_timeout'))
  assert.ok(store.messages.some(message => /再叫一次/.test(message.text ?? '')))
  // 重启后基座会重放同一个回合：seed 之后不能再记一次。
  turns.seed(store.messages)
  await turns.captureTurn({ reply: '', turnId: 't-ver-dies', toolCalls: 2, stopReason: 'failed' }, 'bot-ver')
  assert.equal(store.messages.filter(message => message.meta?.kind === 'turn_stopped').length, 1)
  // 重发的那一拍也没跑完：如实收口并说清原因，不让人等满十分钟的超时。
  await turns.captureTurn({ reply: '', turnId: 't-ver-dies-2', toolCalls: 2, stopReason: 'failed' }, 'bot-ver')
  assert.equal(turns.busyReview(), false)
  const receipt = store.messages.find(message => message.meta?.kind === 'review_timeout')
  assert.ok(receipt)
  // 一次停下只留一张收据：两次停止写进同一张收据的经过里，不再一人一条系统消息。
  assert.match(receipt.text, /没有跑完/)
  assert.equal(receipt.meta.attempts.length, 2)
  assert.ok(receipt.meta.attempts.every(attempt => /没有跑完/.test(attempt.text)))
  // 每人一条的复核消息不再单独落账；单回合的停止记录还在，但界面按账本隐藏（见 chain.test）。
  assert.equal(store.messages.filter(message => message.kind === 'system' && message.meta?.kind === undefined && /这一轮仍未通过/.test(message.text ?? '')).length, 0)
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
  // 甲 交了一个没覆盖要求的 PASS：催两次仍不补才作废。
  await review.consume({ turn: { reply: '' }, memberId: 'verifier', turnId: 't1', room, calls: [call, proofCall] })
  await review.consume({ turn: { reply: '' }, memberId: 'verifier', turnId: 't2', room, calls: [call, proofCall] })
  await review.consume({ turn: { reply: '' }, memberId: 'verifier', turnId: 't2b', room, calls: [call, proofCall] })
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


test('a rejection hands the verifier findings and their checks to the executor', async () => {
  const room = makeRoom({ verifiers: ['verifier'] })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '', changedFiles: ['src/slug.js'] },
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
  await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [{
      name: 'mcp__lodge_gate__submit_verdict',
      input: JSON.stringify({
        decision: 'REJECT',
        reason: '非法字符应该是删掉',
        findings: [{
          title: 'c3 未完成：下划线被当成分隔符',
          severity: 'blocker',
          evidence: "slugify('A_B!') 得到 'a-b'，应为 'ab'",
          check: "node -e \"import('./src/slug.js').then(m=>process.exit(m.slugify('A_B!')==='ab'?0:1))\"",
        }],
      }),
    }],
  })
  const reworkPrompt = sent.map(item => item.prompt).join('\n')
  assert.match(reworkPrompt, /下划线被当成分隔符/)
  assert.match(reworkPrompt, /slugify\('A_B!'\) 得到 'a-b'/)
  assert.match(reworkPrompt, /node -e/)
  // 返工不是一段说明：执行官拿到同一份执行官视图，NCR 和视图一起送出。
  assert.match(reworkPrompt, /^当前步骤：第 1 步「impl」/m)
  assert.match(reworkPrompt, /这一步要交付：ship it/)
  assert.match(reworkPrompt, /不合格报告（第 1 次）/)
})

test('a reject that is only a coverage gap goes to the planner, not back to the executor', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
    leadMemberId: 'planner',
    members: [
      { id: 'planner', role: 'lead', roleKind: 'planner', body: { kind: 'base', name: 'Planner' } },
      { id: 'executor', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
      { id: 'verifier', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Verifier' } },
    ],
    plan: {
      contract: {
        outcomes: [{ id: 'c3', statement: '语气自然', acceptance: { kind: 'judgment', why: '读起来像人' } }],
      },
    },
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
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
  await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [{
      name: 'mcp__lodge_gate__submit_verdict',
      input: JSON.stringify({
        decision: 'REJECT',
        reason: 'c3 没有被检查盯住',
        coverageGaps: [{ clauseId: 'c3', why: '没有命令能判断语气是否自然' }],
      }),
    }],
  })
  // 交付是对的：执行官不该拿到重做。
  assert.equal(sent.some(item => item.memberId === 'executor'), false)
  assert.ok(!store.messages.some(message => message.kind === 'rework'))
  // 缺口是契约问题：规划师改这一条的验收方式，平台按新标准重新复核。
  const planner = sent.find(item => item.memberId === 'planner')
  assert.ok(planner)
  assert.match(planner.prompt, /amend_acceptance/)
  assert.match(planner.prompt, /c3/)
  assert.match(planner.prompt, /没有命令能判断语气是否自然/)
  assert.ok(store.events.some(event => event.type === 'review.contract_gap_routed'))
})

test('a coverage gap waits while a rework is already pending', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
    leadMemberId: 'planner',
    members: [
      { id: 'planner', role: 'lead', roleKind: 'planner', body: { kind: 'base', name: 'Planner' } },
      { id: 'executor', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
      { id: 'verifier', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Verifier' } },
    ],
    plan: {
      contract: {
        outcomes: [{ id: 'c3', statement: '语气自然', acceptance: { kind: 'judgment', why: '读起来像人' } }],
      },
    },
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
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
  // 复核期间上一拍已经排了重做，还没交回：规划师不该同时被叫去改验收方式。
  store.appendMessage('room-1', { kind: 'rework', authorId: 'planner', text: '退回重做', meta: { stage: 0 } })
  await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't-gap-defer',
    room,
    calls: [{
      name: 'mcp__lodge_gate__submit_verdict',
      input: JSON.stringify({
        decision: 'REJECT',
        reason: 'c3 没有被检查盯住',
        coverageGaps: [{ clauseId: 'c3', why: '没有命令能判断语气是否自然' }],
      }),
    }],
  })
  assert.equal(sent.some(item => item.memberId === 'planner'), false)
  assert.equal(sent.some(item => item.memberId === 'executor'), false)
  assert.ok(store.events.some(event => event.type === 'review.gap_deferred'))
})

test('a gap plus a checked blocker finding goes back to the executor', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
    leadMemberId: 'planner',
    members: [
      { id: 'planner', role: 'lead', roleKind: 'planner', body: { kind: 'base', name: 'Planner' } },
      { id: 'executor', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
      { id: 'verifier', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Verifier' } },
    ],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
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
  await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [{
      name: 'mcp__lodge_gate__submit_verdict',
      input: JSON.stringify({
        decision: 'REJECT',
        reason: '实现写错了',
        coverageGaps: [{ clauseId: 'c3', why: '没有命令能判断语气是否自然' }],
        findings: [{
          title: 'c1 未完成：输出还是英文',
          severity: 'blocker',
          evidence: '跑 node index.js 输出了 hello',
          check: 'node index.js | grep -q 你好',
        }],
      }),
    }],
  })
  // 带可复跑 check 的 blocker finding 是交付问题，执行官先修；缺口可以一并写进返工说明。
  assert.ok(store.messages.some(message => message.kind === 'rework'))
  const executor = sent.find(item => item.memberId === 'executor')
  assert.ok(executor)
  assert.match(executor.prompt, /c1 未完成/)
  assert.match(executor.prompt, /node index\.js/)
  assert.equal(sent.some(item => item.memberId === 'planner'), false)
})

test('a result that claims none of the stage requirements is sent back for a claim', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it', clauseIds: ['c1', 'c2'] }],
    plan: {
      contract: {
        outcomes: [
          { id: 'c1', statement: '有清单', acceptance: { kind: 'judgment', why: '读一遍' } },
          { id: 'c2', statement: '能跑', acceptance: { kind: 'judgment', why: '跑一遍' } },
        ],
      },
    },
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    authorId: 'executor',
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', diff: '', claimedOutcomes: ['c1'] },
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
  const first = await review.request(0)
  // 交回的形状不对：先让执行官补认领，不把验收员叫起来。
  assert.equal(first.requested, false)
  assert.equal(first.reason, 'handoff')
  assert.equal(sent.some(item => item.memberId === 'verifier'), false)
  const nudge = sent.find(item => item.memberId === 'executor')
  assert.ok(nudge)
  assert.match(nudge.prompt, /c2/)
  assert.match(nudge.prompt, /outcomes/)
  assert.ok(store.messages.some(message => /没被认领/.test(message.text ?? '')))
  // 催补交同时落成一次性房间事实；否则完成态的补交回合会被迟到规则当成旧回合。
  assert.deepEqual(store.readRoom('room-1')?.supplement?.targets, ['executor'])

  // 补了认领就照常复核。
  store.appendMessage('room-1', {
    authorId: 'executor',
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', diff: '', claimedOutcomes: ['c1', 'c2'] },
  })
  const second = await review.request(0)
  assert.equal(second.requested, true)
})

test('a round where nobody used the claim field is reviewed as before', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it', clauseIds: ['c1'] }],
    plan: { contract: { outcomes: [{ id: 'c1', statement: '有清单', acceptance: { kind: 'judgment', why: '读一遍' } }] } },
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    authorId: 'executor',
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', diff: '' },
  })
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: 'm1' }),
    updateTasks: () => {},
  })
  // 整轮没人写认领，就当还没用上新形状：不拿一个没人用过的栏位把房间卡住。
  assert.equal((await review.request(0)).requested, true)
})

test('a verifier turn that does not finish is retried once before the round gives up', async () => {
  // 真房：验收员的 claude 回合静默挂了，整拍复核作废、要人点“再叫一次”。
  // 一次抖动不该变成一次停摆：平台先自己重发这一拍，连续失败才交给人。
  const room = makeRoom({
    verifiers: ['verifier'],
    leadMemberId: 'planner',
    members: [
      { id: 'planner', role: 'lead', roleKind: 'planner', body: { kind: 'base', name: 'Planner' } },
      { id: 'executor', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
      { id: 'verifier', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Verifier' } },
    ],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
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
  const verifierSends = () => sent.filter(item => item.memberId === 'verifier').length
  assert.equal(verifierSends(), 1)

  // 第一次没跑完：平台重发同一拍，不落“复核超时”。
  assert.equal(await review.fail({ memberId: 'verifier', reason: '被停下' }), true)
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(store.events.some(event => event.type === 'review.retried'))
  assert.equal(verifierSends(), 2)
  assert.equal(store.messages.some(message => message.meta?.kind === 'review_timeout'), false)

  // 第二次还没跑完：这一拍如实收口，交给人；两次经过都在这张收据里。
  assert.equal(await review.fail({ memberId: 'verifier', reason: '被停下' }), true)
  assert.ok(store.events.some(event => event.type === 'review.timeout'))
  const receipt = store.messages.find(message => message.meta?.kind === 'review_timeout')
  assert.ok(receipt)
  assert.match(receipt.text, /没有跑完/)
  assert.equal(receipt.meta.reason, 'stopped')
  assert.equal(receipt.meta.attempts.length, 2)
  assert.equal(verifierSends(), 2)
})

test('a red machine check is returned before the verifier turn', async () => {
  // 契约说这条要求能机器判，平台的收据是红的：验收员没有可判的机器事实，
  // 机器门先退回，不花一回合模型复核。
  const dir = mkdtempSync(join(tmpdir(), 'lodge-machine-gate-'))
  registerWorkspaceProvider('test-machine-gate', {
    capabilities: () => ({}),
    isolatedCopy: () => ({ path: dir }),
    removeIsolatedCopy: () => {},
  })
  const room = makeRoom({
    verifiers: ['verifier'],
    leadMemberId: 'planner',
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it', clauseIds: ['c1'], assignees: ['executor'] }],
    plan: {
      contract: {
        outcomes: [{
          id: 'c1',
          statement: '能跑',
          observable: '跑一下',
          acceptance: { kind: 'evidence', visual: false },
        }],
      },
    },
    workers: ['executor'],
    repoPath: dir,
    workspace: { provider: 'test-machine-gate' },
    members: [
      { id: 'planner', role: 'lead', roleKind: 'planner', body: { kind: 'base', name: 'Planner' } },
      { id: 'executor', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
      { id: 'verifier', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Verifier' } },
    ],
  })
  const store = fakeStore(room)
  const evidence = store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: {
      stage: 0,
      kind: 'result',
      resultText: '',
      diff: '',
      changedFiles: [],
      claimedOutcomes: ['c1'],
      proof: { outcomeChecks: [{ outcomeId: 'c1', command: 'node check.mjs' }] },
    },
  })
  // 检查交过、但平台收据是红的：认领/补交都不会再拦，机器门应该在这里挡住。
  store.appendEvent('room-1', 'check.receipt', {
    id: 'cr-failed',
    deliveryId: evidence.id,
    clauseIds: ['c1'],
    status: 'failed',
    vacuous: false,
    mutationStatus: 'unknown',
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
  const result = await review.request(0)
  assert.equal(result.reason, 'machine-gate')
  assert.equal(sent.some(item => item.memberId === 'verifier'), false)
  assert.ok(store.events.some(event => (
    event.type === 'review.short_circuit' && event.payload?.reason === 'machine-gate'
  )))
  const verdict = store.messages.find(message => message.kind === 'verdict' && message.meta?.platform === true)
  assert.ok(verdict)
  assert.match(verdict.text, /没跑绿/)
  rmSync(dir, { recursive: true, force: true })
})

test('a red contract check goes straight back to the executor without a verifier turn', async () => {
  // 平台已经知道交付没过自己的检查：这一拍不再花一回合模型复核，直接退回。
  const dir = mkdtempSync(join(tmpdir(), 'lodge-red-check-'))
  registerWorkspaceProvider('test-red-check', {
    capabilities: () => ({}),
    isolatedCopy: () => ({ path: dir }),
    removeIsolatedCopy: () => {},
  })
  const room = makeRoom({
    verifiers: ['verifier'],
    leadMemberId: 'planner',
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it', clauseIds: ['c1'], assignees: ['executor'] }],
    plan: {
      contract: {
        outcomes: [{
          id: 'c1',
          statement: '能跑',
          observable: '跑一下',
          acceptance: { kind: 'evidence', examples: [{ input: 'node check.mjs', expect: 'ok' }] },
        }],
      },
    },
    workers: ['executor'],
    repoPath: dir,
    workspace: { provider: 'test-red-check' },
    members: [
      { id: 'planner', role: 'lead', roleKind: 'planner', body: { kind: 'base', name: 'Planner' } },
      { id: 'executor', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
      { id: 'verifier', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Verifier' } },
    ],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: {
      stage: 0,
      kind: 'result',
      resultText: '',
      diff: '',
      changedFiles: [],
      claimedOutcomes: ['c1'],
      proof: { outcomeChecks: [{ outcomeId: 'c1', command: 'node check.mjs' }] },
    },
  })
  const sent = []
  const review = createReviewCoordinator({
    // 平台跑检查和跑契约例子走同一个执行端口：交回的检查是红的，例子因此“跑不起来”。
    runCommand: () => ({ status: 'failed', exit: 1, output: 'boom' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    updateTasks: () => {},
  })
  const result = await review.request(0)
  rmSync(dir, { recursive: true, force: true })
  assert.equal(result.reason, 'red-check')
  // 验收员没有被叫起来。
  assert.equal(sent.some(item => item.memberId === 'verifier'), false)
  assert.ok(store.events.some(event => event.type === 'review.short_circuit'))
  // 平台跑过的检查留下一张收据；事件和判定只引用它的 id。
  const evidence = store.messages.find(message => message.kind === 'evidence')
  const receipt = store.events.find(event => event.type === 'check.receipt')?.payload
  assert.equal(receipt.deliveryId, evidence.id)
  assert.equal(receipt.taskContentHash, taskPackageOf({
    room: store.readRoom(),
    messages: store.readMessages(),
    stage: room.stages[0],
    stageIndex: 0,
  }).taskContentHash)
  assert.deepEqual(receipt.clauseIds, ['c1'])
  assert.equal(receipt.command, 'node check.mjs')
  const reviewAcceptance = store.events.find(event => event.type === 'review.acceptance')
  assert.equal(reviewAcceptance.payload.checks[0].receiptId, receipt.id)
  // 平台判定是完整契约：规划师随后的决定要靠 judgmentOf 认出它（真房：认不出 → 交接停摆）。
  const platformVerdict = store.messages.find(message => message.kind === 'verdict')
  assert.equal(judgmentOf(platformVerdict)?.decision, 'reject')
  assert.equal(platformVerdict.meta.acceptanceChecks[0].receiptId, receipt.id)
  // 退回执行官重做，理由里带着没跑绿的命令。
  assert.ok(store.messages.some(message => message.kind === 'rework' && /node check\.mjs/.test(message.meta?.note ?? '')))
  assert.ok(sent.some(item => item.memberId === 'executor'))
})



test('a small machine-only step skips the verifier and advances on a platform pass', async () => {
  // 这一步每条要求都能由检查判、检查全绿并绑住改动、改动都在计划文件里：
  // 不起整轮验收员，平台落一条判定继续推进。
  const dir = mkdtempSync(join(tmpdir(), 'lodge-fast-path-'))
  registerWorkspaceProvider('test-fast-path', {
    capabilities: () => ({}),
    isolatedCopy: () => ({ path: dir }),
    removeIsolatedCopy: () => {},
  })
  const room = makeRoom({
    verifiers: ['verifier'],
    leadMemberId: 'planner',
    stages: [{
      title: 'impl',
      kind: 'deliverable',
      state: 'active',
      deliverable: 'ship it',
      clauseIds: ['c1'],
      assignees: ['executor'],
      packages: [{ title: '导出', files: ['src/a.js'], clauseIds: ['c1'] }],
    }],
    plan: {
      contract: {
        outcomes: [{
          id: 'c1',
          statement: '能跑',
          observable: '跑一下',
          acceptance: { kind: 'evidence', examples: [{ input: 'node check.mjs', expect: 'ok' }] },
        }],
      },
    },
    workers: ['executor'],
    repoPath: dir,
    workspace: { provider: 'test-fast-path' },
    members: [
      { id: 'planner', role: 'lead', roleKind: 'planner', body: { kind: 'base', name: 'Planner' } },
      { id: 'executor', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
      { id: 'verifier', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Verifier' } },
    ],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: {
      stage: 0,
      kind: 'result',
      resultText: '',
      diff: '',
      changedFiles: ['src/a.js'],
      claimedOutcomes: ['c1'],
      proof: { outcomeChecks: [{ outcomeId: 'c1', command: 'node check.mjs' }] },
    },
  })
  const sent = []
  const advanced = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed', exit: 0, stdout: 'ok' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    advanceStage: async (_roomId, stage) => {
      advanced.push(stage)
      return { ok: true }
    },
    sendToMember: async (...args) => {
      sent.push(args)
      return { messageId: 'm1' }
    },
    updateTasks: () => {},
  })
  const result = await review.request(0)
  await new Promise(resolve => setImmediate(resolve))
  rmSync(dir, { recursive: true, force: true })
  assert.equal(result.requested, false)
  assert.equal(result.reason, 'fast-path')
  assert.deepEqual(sent, [], '没有叫验收员')
  assert.deepEqual(advanced, [0], '平台判定直接推进')
  const verdict = store.messages.find(message => message.kind === 'verdict')
  assert.equal(verdict?.meta?.fastPath, true)
  assert.ok(store.events.some(event => event.type === 'review.fast_path'))
})

test('a normal PASS verdict references the check receipt instead of copying its output', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-receipt-pass-'))
  registerWorkspaceProvider('test-receipt-pass', {
    capabilities: () => ({}),
    isolatedCopy: () => ({ path: dir }),
    removeIsolatedCopy: () => {},
  })
  const room = makeRoom({
    verifiers: ['verifier'],
    autoDeliver: true,
    leadMemberId: 'planner',
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it', clauseIds: ['c1'], assignees: ['executor'] }],
    plan: {
      contract: {
        outcomes: [{
          id: 'c1',
          statement: '能跑',
          observable: '跑一下',
          acceptance: { kind: 'evidence', examples: [{ input: 'node check.mjs', expect: 'ok' }] },
        }],
      },
    },
    workers: ['executor'],
    repoPath: dir,
    workspace: { provider: 'test-receipt-pass' },
    // 高风险步骤不走小任务快路：这一条测的是验收员自己提交判定。
    workRound: { id: 'round-1', status: 'active', highRisk: true },
    members: [
      { id: 'planner', role: 'lead', roleKind: 'planner', body: { kind: 'base', name: 'Planner' } },
      { id: 'executor', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
      { id: 'verifier', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Verifier' } },
    ],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: {
      stage: 0,
      kind: 'result',
      resultText: '',
      diff: '',
      changedFiles: ['src/a.js'],
      claimedOutcomes: ['c1'],
      proof: { outcomeChecks: [{ outcomeId: 'c1', command: 'node check.mjs' }] },
    },
  })
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed', exit: 0, stdout: 'ok' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    advanceStage: async () => ({ ok: true }),
    sendToMember: async () => ({ messageId: 'm1' }),
  })
  await review.request(0)
  await review.consume({
    turn: { reply: '已提交' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [{
      name: 'mcp__lodge_gate__submit_verdict',
      input: JSON.stringify({
        decision: 'PASS',
        reason: '达标',
        outsideDiff: '无',
        coverage: [{ item: '能跑', evidence: '看过检查输出' }],
        // 契约给了例子：例子是期望不是命令，验收员必须逐条给结论。
        judgments: [{ clauseId: 'c1', decision: 'pass', evidence: '照着例子核对过输出', evidenceRefs: ['check:c1'] }],
        falsify: [{ command: 'node --test' }],
      }),
    }, proofCall],
  })
  rmSync(dir, { recursive: true, force: true })

  const verdict = store.messages.find(message => message.kind === 'verdict')
  const receipt = store.events.find(event => event.type === 'check.receipt')?.payload
  assert.equal(verdict.meta.acceptanceChecks[0].receiptId, receipt.id)
  assert.equal('output' in verdict.meta.acceptanceChecks[0], false)
})

test('a contract that changed only its examples is reviewed again, not reused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-reuse-pass-'))
  writeFileSync(join(dir, 'slug.mjs'), 'console.log("a-b")\n')
  registerWorkspaceProvider('test-reuse-pass', {
    capabilities: () => ({}),
    isolatedCopy: () => ({ path: dir }),
    removeisolatedCopy: () => {},
    removeIsolatedCopy: () => {},
  })
  const room = makeRoom({
    verifiers: ['verifier'],
    leadMemberId: 'planner',
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it', clauseIds: ['c1'], assignees: ['executor'], contractRevision: 2 }],
    plan: {
      contract: {
        outcomes: [{
          id: 'c1',
          statement: '空格变成 -',
          observable: 'slugify("a b") 得 a-b',
          acceptance: { kind: 'evidence', examples: [{ input: 'node slug.mjs', expect: 'a-b' }] },
        }],
      },
    },
    workers: ['executor'],
    repoPath: dir,
    workspace: { provider: 'test-reuse-pass' },
    // 高风险步骤不走小任务快路：旧票必须按新例子再复核一次。
    workRound: { id: 'round-1', status: 'active', highRisk: true },
    members: [
      { id: 'planner', role: 'lead', roleKind: 'planner', body: { kind: 'base', name: 'Planner' } },
      { id: 'executor', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
      { id: 'verifier', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Verifier' } },
    ],
  })
  const store = fakeStore(room)
  const evidence = store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: {
      stage: 0,
      kind: 'result',
      resultText: '',
      diff: '',
      changedFiles: [],
      claimedOutcomes: ['c1'],
      proof: { outcomeChecks: [{ outcomeId: 'c1', command: 'node slug.mjs' }] },
    },
  })
  store.appendMessage('room-1', {
    kind: 'verdict',
    authorId: 'verifier',
    seq: 999,
    // 这票看的是上一版契约：改版之后不能再拿来充当新标准的通过。
    meta: { pass: true, stage: 0, evidenceId: evidence.id, verifier: 'verifier', contractRevision: 1, judgment: { decision: 'pass', reason: '看过' } },
  })
  const sent = []
  const advanced = []
  const review = createReviewCoordinator({
    // 例子也在同一个执行端口上跑：它要给出期待的输出，平台才比得上。
    runCommand: async ({ command }) => (
      /slug\.mjs/.test(String(command))
        ? { status: 'passed', exit: 0, stdout: 'a-b' }
        : { status: 'passed', exit: 0, stdout: '' }
    ),
    store,
    roomId: 'room-1',
    emit: () => {},
    advanceStage: async (_roomId, stage) => {
      advanced.push(stage)
      return { ok: true }
    },
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    updateTasks: () => {},
  })
  const result = await review.request(0, { recheck: true })
  await new Promise(resolve => setImmediate(resolve))
  rmSync(dir, { recursive: true, force: true })
  assert.equal(result.requested, true)
  // 改版后的旧票不算数：验收员要按新标准再看一次。
  assert.equal(sent.some(item => item.memberId === 'verifier'), true)
  assert.equal(store.events.some(event => event.type === 'review.reused'), false)
  assert.deepEqual(advanced, [])
})

test('a rejection goes through the durable queue instead of a direct send', async () => {
  const room = makeRoom({ verifiers: ['verifier'] })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '', changedFiles: ['src/slug.js'] },
  })
  const sent = []
  const queued = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    queueWork: async request => {
      queued.push(request)
      return true
    },
  })
  await review.request(0)
  await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [{
      name: 'mcp__lodge_gate__submit_verdict',
      input: JSON.stringify({
        decision: 'REJECT',
        reason: '非法字符应该是删掉',
        findings: [{
          title: 'c3 未完成：下划线被当成分隔符',
          severity: 'blocker',
          evidence: "slugify('A_B!') 得到 'a-b'，应为 'ab'",
          check: "node -e \"import('./src/slug.js').then(m=>process.exit(m.slugify('A_B!')==='ab'?0:1))\"",
        }],
      }),
    }],
  })
  assert.equal(queued.length, 1)
  assert.equal(queued[0].rework, true)
  assert.equal(queued[0].stageIndex, 0)
  assert.deepEqual(queued[0].only, ['executor'])
  assert.match(queued[0].note, /下划线被当成分隔符/)
  // 返工不再由 settle 直接发给执行官：只发了复核请求。
  assert.equal(sent.length, 1)
  assert.equal(sent[0].memberId, 'verifier')
})

test('a rework only carries the requirements the verdict still rejects', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it', clauseIds: ['c1', 'c2'] }],
    plan: {
      contract: {
        outcomes: [
          { id: 'c1', statement: '能跑', observable: '跑一下', acceptance: { kind: 'judgment', why: '看输出' } },
          { id: 'c2', statement: '语气自然', observable: '读起来像人', acceptance: { kind: 'judgment', why: '读起来像人' } },
        ],
      },
    },
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '', changedFiles: ['src/a.js'] },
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
  await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [{
      name: 'mcp__lodge_gate__submit_verdict',
      input: JSON.stringify({
        decision: 'REJECT',
        reason: 'c1 还跑不起来',
        judgments: [
          { clauseId: 'c1', decision: 'fail', evidence: 'node check.mjs 退出 1' },
          { clauseId: 'c2', decision: 'pass', evidence: '读起来没问题', evidenceRefs: ['file:src/a.js'] },
        ],
      }),
    }],
  })
  const executorPrompt = sent.filter(item => item.memberId === 'executor').map(item => item.prompt).join('\n')
  // 退回范围写进交接：只修 c1，c2 已经判过 pass，不再重做。
  assert.match(executorPrompt, /这次返工只覆盖这些没过的要求：\[c1\]/)
  assert.doesNotMatch(executorPrompt, /\[c2\] 语气自然/)
  const rework = store.messages.find(message => message.kind === 'rework')
  assert.match(rework.meta.note, /这次返工只覆盖这些没过的要求：\[c1\]/)
})

test('an old contract outcome without an acceptance still reaches the verifier', async () => {
  // 老契约没有 acceptance.kind：它不是“能机器判”，机器门不能挡，执行官也补不出检查。
  const room = makeRoom({
    verifiers: ['verifier'],
    leadMemberId: 'planner',
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it', clauseIds: ['c1'], assignees: ['executor'] }],
    plan: {
      contract: {
        revision: 0,
        outcomes: [{ id: 'c1', statement: '老要求', observable: '看一眼' }],
      },
    },
    workers: ['executor'],
    members: [
      { id: 'planner', role: 'lead', roleKind: 'planner', body: { kind: 'base', name: 'Planner' } },
      { id: 'executor', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
      { id: 'verifier', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Verifier' } },
    ],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '', changedFiles: [], claimedOutcomes: ['c1'] },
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
  const result = await review.request(0)
  assert.notEqual(result.reason, 'machine-gate')
  assert.equal(sent.some(item => item.memberId === 'verifier'), true)
})

test('a verdict records the stage contract revision, not the plan revision', async () => {
  // 契约只改了一部分步骤：未受影响的步骤保有自己的版本，判定也必须写这一版，
  // 否则复核状态按阶段版本过滤时会丢掉这一票。
  const dir = mkdtempSync(join(tmpdir(), 'lodge-stage-revision-'))
  registerWorkspaceProvider('test-stage-revision', {
    capabilities: () => ({}),
    isolatedCopy: () => ({ path: dir }),
    removeIsolatedCopy: () => {},
  })
  const room = makeRoom({
    verifiers: ['verifier'],
    autoDeliver: true,
    leadMemberId: 'planner',
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it', clauseIds: ['c1'], assignees: ['executor'], contractRevision: 1 }],
    plan: {
      contract: {
        revision: 2,
        outcomes: [{
          id: 'c1',
          statement: '能跑',
          observable: '跑一下',
          acceptance: { kind: 'evidence', examples: [{ input: 'node check.mjs', expect: 'ok' }] },
        }],
      },
    },
    workers: ['executor'],
    repoPath: dir,
    workspace: { provider: 'test-stage-revision' },
    // 高风险步骤不走小任务快路：这一条测的是验收员判定写哪一版契约。
    workRound: { id: 'round-1', status: 'active', highRisk: true },
    members: [
      { id: 'planner', role: 'lead', roleKind: 'planner', body: { kind: 'base', name: 'Planner' } },
      { id: 'executor', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
      { id: 'verifier', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Verifier' } },
    ],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: {
      stage: 0,
      kind: 'result',
      resultText: '',
      diff: '',
      changedFiles: ['src/a.js'],
      claimedOutcomes: ['c1'],
      proof: { outcomeChecks: [{ outcomeId: 'c1', command: 'node check.mjs' }] },
    },
  })
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed', exit: 0, stdout: 'ok' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    advanceStage: async () => ({ ok: true }),
    sendToMember: async () => ({ messageId: 'm1' }),
  })
  await review.request(0)
  await review.consume({
    turn: { reply: '已提交' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [{
      name: 'mcp__lodge_gate__submit_verdict',
      input: JSON.stringify({
        decision: 'PASS',
        reason: '达标',
        outsideDiff: '无',
        coverage: [{ item: '能跑', evidence: '看过检查输出' }],
        judgments: [{ clauseId: 'c1', decision: 'pass', evidence: '核对过', evidenceRefs: ['check:c1'] }],
        falsify: [{ command: 'node --test' }],
      }),
    }, proofCall],
  })
  const verdict = store.messages.find(message => message.kind === 'verdict')
  assert.equal(verdict?.meta?.contractRevision, 1)
  rmSync(dir, { recursive: true, force: true })
})
