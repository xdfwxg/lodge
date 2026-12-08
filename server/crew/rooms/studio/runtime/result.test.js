import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { registerWorkspaceProvider } from '../../../workspace/index.js'
import { createResultMarker } from './result.js'

let providerCount = 0
const providerFor = (source, { vcs = 'git', manifest = null, headThrows = false, changes = null, revertPaths = null, candidate = false, submit = null, filesInCommit = null } = {}) => {
  const id = `test-result-${(providerCount += 1)}`
  registerWorkspaceProvider(id, {
    capabilities: () => ({ candidate, vcs }),
    changes: changes ?? (async () => ({ files: ['src/export.js'], diff: 'diff', status: '' })),
    head: headThrows ? () => { throw new Error('fatal: not a git repository') } : () => 'head',
    ...(typeof manifest === 'function' ? { manifest } : {}),
    ...(typeof revertPaths === 'function' ? { revertPaths } : {}),
    ...(typeof submit === 'function' ? { submit } : {}),
    ...(typeof filesInCommit === 'function' ? { filesInCommit } : {}),
    isolatedCopy: () => {
      const root = mkdtempSync(join(tmpdir(), 'lodge-result-copy-'))
      const path = join(root, 'repo')
      mkdirSync(path, { recursive: true })
      cpSync(source, path, { recursive: true })
      return { root, path }
    },
    removeIsolatedCopy: ({ copy }) => rmSync(copy.root, { recursive: true, force: true }),
  })
  return id
}

const setup = (proof, options = {}) => {
  const source = mkdtempSync(join(tmpdir(), 'lodge-result-repo-'))
  writeFileSync(join(source, 'ok.mjs'), 'process.exit(0)\n')
  const provider = providerFor(source, options)
  const room = {
    id: 'room-1',
    name: 'Room',
    state: 'active',
    workRound: { id: 'round-1', status: 'active' },
    repoPath: source,
    worktrees: { executor: source },
    workspace: { provider },
    orchestration: 'pipeline',
    members: options.members ?? [{ id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor' }],
    stages: [{
      title: '实现',
      kind: 'deliverable',
      state: 'active',
      deliverable: '导出按钮能用',
      packages: [{ title: '导出', files: ['src/export.js'], clauseIds: ['export'] }],
    }],
  }
  const messages = []
  const events = []
  const store = {
    readRoom: () => room,
    readMessages: () => messages,
    readAssignments: () => options.assignments ?? [],
    appendMessage: (_roomId, message) => { messages.push({ id: `m${messages.length + 1}`, ...message, seq: messages.length + 1 }); return messages.at(-1) },
    appendEvent: (roomId, type, payload) => { events.push({ roomId, type, payload }) },
    updateRound: (_roomId, mutate) => {
      const change = mutate(room)
      return change === null ? null : room
    },
  }
  const baseMarker = createResultMarker({
    store,
    roomId: room.id,
    review: options.review ?? { request: async () => ({ requested: true }) },
    markProgress: () => {},
    filePort: { read: path => readFileSync(path) },
    retryStage: options.retryStage ?? null,
  })
  const proofSubmission = proof === null || proof === undefined ? null : { kind: 'command', ...proof }
  const marker = {
    ...baseMarker,
    markResultReady: (roomValue, stageIndex, turnId, worked, resultText = '', memberId = '', grant = null, options = {}) => (
      baseMarker.markResultReady(roomValue, stageIndex, turnId, worked, resultText, memberId, grant, {
        ...options,
        submission: proofSubmission === null ? null : { files: [], outcomes: [], proof: proofSubmission },
      })
    ),
  }
  return { room, source, messages, events, marker }
}

test('a result the review entry sent back is requested again after the executor fixes it', async () => {
  // 复核入口因为“没认领 / 没检查”退回时，交接并没有发生；
  // 执行官补齐后再交同一份结果，复核必须重新发起，不能被“同一 HEAD 不再送审”吞掉。
  const calls = []
  const ctx = setup({ entry: 'node ok.mjs', steps: [] }, {
    review: {
      request: async () => {
        calls.push(Date.now())
        return calls.length === 1 ? { requested: false, reason: 'handoff' } : { requested: true }
      },
    },
  })
  try {
    ctx.room.members.push({ id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier' })
    ctx.room.verifiers = ['verifier']
    await ctx.marker.markResultReady(ctx.room, 0, 't1', true, 'done', 'executor')
    await ctx.marker.markResultReady(ctx.room, 0, 't2', true, 'done', 'executor')
    assert.equal(calls.length, 2)
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('a worktree the platform cannot read is not captured as an empty delivery', async () => {
  const ctx = setup(null, { changes: async () => ({ unread: true, files: [], diff: '', status: '' }) })
  try {
    await ctx.marker.markResultReady(ctx.room, 0, 't-unread', true, 'done', 'executor')
    // 读不到改动就没有可信的交付事实：不写“结果已经好了”，也不送审。
    assert.equal(ctx.messages.some(message => message.kind === 'evidence' && message.meta?.kind === 'result'), false)
    assert.equal(ctx.room.blocked?.reason, 'unfixed')
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('the delivered evidence records a content hash for each output file', async () => {
  const ctx = setup({ entry: 'node ok.mjs', steps: [] })
  try {
    mkdirSync(join(ctx.source, 'src'), { recursive: true })
    const body = 'export const x = 1\n'
    writeFileSync(join(ctx.source, 'src/export.js'), body)
    await ctx.marker.markResultReady(ctx.room, 0, 't-hash', true, 'done', 'executor')
    const evidence = ctx.messages.find(message => message.kind === 'evidence' && message.meta?.kind === 'result')
    assert.deepEqual(evidence.meta.outputs, [{
      path: 'src/export.js',
      bytes: Buffer.byteLength(body),
      sha256: createHash('sha256').update(body).digest('hex'),
    }])
    // 改内容再交一次：哈希跟着内容变，复现包才对得上“交的是哪一份”。
    writeFileSync(join(ctx.source, 'src/export.js'), 'export const x = 2\n')
    await ctx.marker.markResultReady(ctx.room, 0, 't-hash-2', true, 'done', 'executor')
    const again = ctx.messages.filter(message => message.kind === 'evidence' && message.meta?.kind === 'result').at(-1)
    assert.notEqual(again.meta.outputs[0].sha256, evidence.meta.outputs[0].sha256)
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('the delivered evidence carries the hosts the turn actually reached', async () => {
  const ctx = setup({ entry: 'node ok.mjs', steps: [] })
  try {
    const egress = [
      { host: 'api.deepseek.com', port: 443, verdict: 'allowed', count: 4 },
      { host: 'example.com', port: 80, verdict: 'denied', count: 1 },
    ]
    await ctx.marker.markResultReady(ctx.room, 0, 't-egress', true, 'done', 'executor', null, { egress })
    const evidence = ctx.messages.find(message => message.kind === 'evidence' && message.meta?.kind === 'result')
    assert.deepEqual(evidence.meta.egress, egress)
    // 没有记录就不写这个键，不补想象。
    await ctx.marker.markResultReady(ctx.room, 0, 't-no-egress', true, 'done', 'executor')
    const plain = ctx.messages.filter(message => message.kind === 'evidence' && message.meta?.kind === 'result').at(-1)
    assert.equal(plain.meta.egress, undefined)
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('an output file too large to hash is reported as skipped, not dropped', async () => {
  const ctx = setup({ entry: 'node ok.mjs', steps: [] }, {
    changes: async () => ({ files: ['src/big.bin'], diff: 'diff', status: '' }),
  })
  try {
    ctx.room.stages[0].packages[0].files.push('src/big.bin')
    mkdirSync(join(ctx.source, 'src'), { recursive: true })
    writeFileSync(join(ctx.source, 'src/big.bin'), Buffer.alloc(8 * 1024 * 1024 + 1))
    await ctx.marker.markResultReady(ctx.room, 0, 't-big', true, 'done', 'executor')
    const evidence = ctx.messages.find(message => message.kind === 'evidence' && message.meta?.kind === 'result')
    assert.deepEqual(evidence.meta.outputsSkipped, [{ path: 'src/big.bin', reason: 'too-large' }])
    assert.equal(evidence.meta.outputs, undefined)
    assert.equal(evidence.meta.outputsOmitted, undefined)
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('a worker proof is carried into the delivered evidence as commands', async () => {
  const ctx = setup({ entry: 'node ok.mjs', steps: ['node ok.mjs'] }, {
    assignments: [{
      id: 'as-1',
      stageIndex: 0,
      toMemberId: 'executor',
      reason: 'dispatch',
      sentAt: 1,
      createdAt: 1,
      context: { taskContentHash: `sha256:${'a'.repeat(64)}` },
    }],
  })
  try {
    await ctx.marker.markResultReady(ctx.room, 0, 't1', true, 'done', 'executor')
    const evidence = ctx.messages.find(message => message.kind === 'evidence')
    assert.equal(evidence.meta.proof.status, 'verified')
    const receipts = ctx.events.filter(event => event.type === 'check.receipt' && event.payload.phase === 'self-check')
    assert.ok(receipts.some(event => event.payload.command === 'node ok.mjs'))
    // 证明不再带 clause 语义：要求覆盖归验收员。
    assert.equal('missingClauses' in evidence.meta.proof, false)
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('a non-git workspace returns out-of-package changes before review', async () => {
  const retries = []
  const ctx = setup({
    entry: 'node ok.mjs',
    steps: ['node ok.mjs'],
  }, {
    vcs: 'none',
    manifest: () => [
      { path: 'src/export.js', sha256: 'a' },
      { path: 'src/other.js', sha256: 'b' },
    ],
    retryStage: async (room, stage, options) => { retries.push(options) },
  })
  try {
    ctx.room.stageBaseManifests = { 0: [{ path: 'src/export.js', sha256: 'a' }] }
    await ctx.marker.markResultReady(ctx.room, 0, 't3', true, 'done', 'executor')
    assert.equal(retries.length, 1)
    assert.match(retries[0].note, /工作包之外的改动/)
    assert.match(retries[0].note, /src\/other\.js/)
    assert.equal(ctx.messages.some(message => message.kind === 'evidence'), false)
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('a proof helper outside the package is still a boundary violation', async () => {
  // 证明辅助脚本必须写进工作包；证明命令提到它，不等于它可以绕过写边界。
  const reverted = []
  const ctx = setup({
    entry: 'sh tools/prove.sh',
    steps: [{ clause: 'export', run: 'sh tools/prove.sh', expect: 'exit 0' }],
  }, {
    changes: async () => ({
      files: ['src/export.js', 'tools/prove.sh', 'src/other.js'],
      diff: 'diff',
      status: '?? tools/prove.sh\n M src/other.js',
    }),
    revertPaths: ({ files }) => {
      reverted.push(...files)
      return { reverted: files }
    },
  })
  try {
    await ctx.marker.markResultReady(ctx.room, 0, 't-proof-helper', true, 'done', 'executor')
    assert.deepEqual(reverted, ['tools/prove.sh', 'src/other.js'])
    const evidence = ctx.messages.find(message => message.kind === 'evidence')
    assert.deepEqual(evidence.meta.outOfBounds.files, ['tools/prove.sh', 'src/other.js'])
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('a red proof entry is delivered as failed, with its reason', async () => {
  const ctx = setup({ entry: 'node -e "process.exit(1)"' })
  try {
    await ctx.marker.markResultReady(ctx.room, 0, 't2', true, 'done', 'executor')
    const evidence = ctx.messages.find(message => message.kind === 'evidence')
    assert.equal(evidence.meta.proof.status, 'failed')
    assert.equal(evidence.meta.proof.exit, 1)
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('a turn blocked by the read boundary is not a delivery result', async () => {
  const ctx = setup({ entry: 'node ok.mjs' })
  const reviews = []
  ctx.marker = createResultMarker({
    store: {
      readRoom: () => ctx.room,
      readMessages: () => ctx.messages,
      readAssignments: () => [],
      appendMessage: (_roomId, message) => { ctx.messages.push({ ...message, seq: ctx.messages.length + 1 }); return ctx.messages.at(-1) },
      appendEvent: () => {},
    },
    roomId: ctx.room.id,
    review: { request: async () => { reviews.push(true); return { requested: true } } },
    markProgress: () => {},
  })
  try {
    ctx.room.blocked = { stage: 0, reason: 'read-boundary' }
    await ctx.marker.markResultReady(ctx.room, 0, 't-blocked', true, '已停下', 'executor')
    assert.equal(ctx.messages.some(message => message.kind === 'evidence'), false, 'no evidence for a blocked turn')
    assert.equal(reviews.length, 0, 'no review for a blocked turn')
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})


test('a missing worktree is reported instead of taking the process down', async () => {
  const ctx = setup({
    entry: 'node ok.mjs',
    steps: [{ clause: 'export', run: 'node ok.mjs', expect: 'exit 0' }],
  }, { headThrows: true })
  try {
    await ctx.marker.markResultReady(ctx.room, 0, 't-gone', true, 'done', 'executor')
    assert.match(String(ctx.messages.at(-1)?.text ?? ''), /工作副本不见了/)
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('a resubmission after a rejection is re-reviewed as a recheck, even on the same head', async () => {
  // 规划师改了契约、执行官补了检查：同一份结果必须按新判据重新复核，
  // 不能被“同一 HEAD 不再送审”和“验收退了先重做”两道门一起挡死。
  const calls = []
  const ctx = setup({ entry: 'node ok.mjs', steps: [] }, {
    review: {
      request: async (_stage, options = {}) => {
        calls.push(options)
        return { requested: true }
      },
    },
  })
  try {
    ctx.room.members.push({ id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier' })
    ctx.room.verifiers = ['verifier']
    ctx.messages.push(
      { id: 'e0', kind: 'evidence', seq: 1, ts: Date.now() - 5000, meta: { stage: 0, kind: 'result', head: 'head' } },
      { id: 'v0', kind: 'verdict', seq: 2, ts: Date.now() - 4000, authorId: 'verifier', meta: { stage: 0, pass: false } },
    )
    await ctx.marker.markResultReady(ctx.room, 0, 't9', true, 'done', 'executor')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].recheck, true)
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('a delivery whose candidate cannot be committed stops before review', async () => {
  // 真房：工作副本的 git 写不进去（index.lock 被拒），候选没提交成；
  // 平台仍记录了“结果已经好了”，验收员在复核副本里只看到改动前的内容，白退一轮。
  const ctx = setup({ entry: 'node ok.mjs', steps: [] }, {
    candidate: true,
    submit: () => { throw new Error("fatal: Unable to create '.git/worktrees/worker/index.lock': Operation not permitted") },
  })
  await ctx.marker.markResultReady(ctx.room, 0, 't-unfixed', { files: ['src/export.js'] }, 'done', 'executor')
  assert.equal(ctx.messages.some(message => message.kind === 'evidence'), false)
  assert.equal(ctx.room.blocked?.reason, 'unfixed')
})

const verifierMember = { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier' }

test('a red proof goes back to the executor before any review', async () => {
  const retries = []
  const reviews = []
  const ctx = setup({ entry: 'node -e "process.exit(1)"' }, {
    members: [
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor' },
      verifierMember,
    ],
    assignments: [{
      id: 'as-1',
      stageIndex: 0,
      toMemberId: 'executor',
      reason: 'dispatch',
      sentAt: 1,
      createdAt: 1,
      context: { taskContentHash: `sha256:${'a'.repeat(64)}` },
    }],
    review: { request: async () => { reviews.push(true); return { requested: true } } },
    retryStage: async (room, stage, options) => { retries.push({ stage, options }) },
  })
  try {
    await ctx.marker.markResultReady(ctx.room, 0, 't-red', true, 'done', 'executor')
    assert.equal(retries.length, 1)
    const receipt = ctx.events.find(event => event.type === 'check.receipt')?.payload
    assert.ok(receipt)
    assert.equal(receipt.deliveryId, null)
    assert.equal(receipt.phase, 'self-check')
    assert.match(receipt.taskContentHash, /^sha256:/)
    assert.equal(retries[0].stage, 0)
    assert.deepEqual(retries[0].options.only, ['executor'])
    assert.equal(retries[0].options.rework, false)
    assert.match(retries[0].options.note, /process\.exit\(1\)/)
    assert.match(retries[0].options.note, /退出码：1/)
    assert.equal(reviews.length, 0)
    assert.equal(ctx.messages.some(message => message.kind === 'evidence'), false)
    const notice = ctx.messages.find(message => message.meta?.kind === 'self_check')
    assert.ok(notice)
    assert.equal(notice.meta.command, 'node -e "process.exit(1)"')
    assert.equal(ctx.room.selfCheckRetries?.['0:-1'], 1)
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('the self-check retries once, then the red result goes to review', async () => {
  const retries = []
  const reviews = []
  const ctx = setup({ entry: 'node -e "process.exit(1)"' }, {
    members: [
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor' },
      verifierMember,
    ],
    review: { request: async () => { reviews.push(true); return { requested: true } } },
    retryStage: async () => { retries.push(true) },
  })
  try {
    await ctx.marker.markResultReady(ctx.room, 0, 't-red-1', true, 'done', 'executor')
    await ctx.marker.markResultReady(ctx.room, 0, 't-red-2', true, 'done', 'executor')
    assert.equal(retries.length, 1)
    assert.equal(reviews.length, 1)
    const evidence = ctx.messages.find(message => message.kind === 'evidence')
    assert.equal(evidence.meta.proof.status, 'failed')
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('a green proof never asks the executor to redo the work', async () => {
  const retries = []
  const reviews = []
  const ctx = setup({ entry: 'node ok.mjs', steps: [] }, {
    members: [
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor' },
      verifierMember,
    ],
    review: { request: async () => { reviews.push(true); return { requested: true } } },
    retryStage: async () => { retries.push(true) },
  })
  try {
    await ctx.marker.markResultReady(ctx.room, 0, 't-green', true, 'done', 'executor')
    assert.equal(retries.length, 0)
    assert.equal(reviews.length, 1)
    const evidence = ctx.messages.find(message => message.kind === 'evidence')
    assert.equal(evidence.meta.proof.status, 'verified')
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('a missing proof goes back to the executor with the requirement, not to review', async () => {
  const retries = []
  const reviews = []
  const ctx = setup(null, {
    members: [
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor' },
      verifierMember,
    ],
    review: { request: async () => { reviews.push(true); return { requested: true } } },
    retryStage: async (room, stage, options) => { retries.push(options) },
  })
  try {
    await ctx.marker.markResultReady(ctx.room, 0, 't-missing', true, 'done', 'executor')
    assert.equal(retries.length, 1)
    assert.match(retries[0].note, /submit_work.*proof/)
    assert.equal(reviews.length, 0)
    assert.equal(ctx.messages.some(message => message.kind === 'evidence'), false)
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('a committed out-of-package change goes back to the executor before review', async () => {
  const retries = []
  const ctx = setup({ entry: 'node ok.mjs', steps: [] }, {
    changes: async () => ({ files: [], diff: '', status: '' }),
    filesInCommit: () => ['src/export.js', 'test/a.test.js'],
    retryStage: async (room, stage, options) => { retries.push(options) },
  })
  try {
    await ctx.marker.markResultReady(ctx.room, 0, 't-committed', true, 'done', 'executor')
    assert.equal(retries.length, 1)
    assert.match(retries[0].note, /test\/a\.test\.js/)
    assert.equal(ctx.messages.some(message => message.kind === 'evidence'), false)
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('a repeated out-of-package change stops with a boundary reason, not a signoff', async () => {
  const ctx = setup({ entry: 'node ok.mjs', steps: [] }, {
    changes: async () => ({ files: [], diff: '', status: '' }),
    filesInCommit: () => ['src/export.js', 'test/a.test.js'],
  })
  try {
    await ctx.marker.markResultReady(ctx.room, 0, 't-once', true, 'done', 'executor')
    assert.equal(ctx.messages.some(message => message.kind === 'evidence'), false)
    assert.equal(ctx.room.blocked?.reason, 'boundary')
    assert.equal(ctx.room.blocked?.source, 'out-of-bounds')
    assert.match(ctx.messages.at(-1).text, /仍有工作包之外的改动/)
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})
