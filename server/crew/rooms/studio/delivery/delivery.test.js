import assert from 'node:assert/strict'
import test from 'node:test'
import { buildDelivery, traceOfDelivery } from './delivery.js'
import { presentRoom } from '../../../presentation.js'

const room = (over = {}) => ({
  id: 'room-1',
  name: '设置页保存',
  goal: '保存后刷新仍生效',
  state: 'idle',
  activeRoundId: null,
  workRound: { id: 'round-1', status: 'completed' },
  completedAt: 100,
  completedCommit: 'abcdef123456',
  independence: 'degraded',
  members: [{ id: 'verifier', name: '复核', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-verifier', name: 'Verifierf0d790' } }],
  workspace: { provider: 'git', capabilities: { vcs: 'git', commit: true } },
  stages: [
    { title: '对齐', kind: 'decision', state: 'passed' },
    { title: '实现', kind: 'deliverable', state: 'passed', deliverable: '保存后刷新仍生效' },
  ],
  ...over,
})

const messages = [
  { id: 'e1', kind: 'evidence', seq: 1, ts: 10, meta: { stage: 1, kind: 'result', changedFiles: ['src/a.js'], proof: { entry: 'npm test', status: 'verified', exit: 0 } } },
  { id: 'v1', kind: 'verdict', authorId: 'verifier', seq: 2, ts: 11, text: 'PASS', meta: { stage: 1, pass: true, evidenceId: 'e1' } },
]

test('a delivered result carries the boundary it actually ran in', () => {
  const grant = { work: 'read-write', network: 'none', backend: 'mxc', capabilities: { gaps: [] } }
  const withGrant = messages.map(message => (
    message.id === 'e1' ? { ...message, meta: { ...message.meta, grant } } : message
  ))
  const delivery = buildDelivery(room(), withGrant)
  assert.deepEqual(delivery.stages[1].results[0].grant, grant)
})

test('a human release marks the stage accepted instead of rejected', () => {
  const releasedMessages = [
    ...messages.slice(0, 1),
    { id: 'v1', kind: 'verdict', authorId: 'verifier', seq: 2, ts: 11, text: '还差一点', meta: { stage: 1, pass: false, evidenceId: 'e1' } },
    { id: 'r1', kind: 'system', seq: 3, ts: 12, text: '人已放行这一步', meta: { kind: 'human_release', stage: 1 } },
  ]
  const delivery = buildDelivery(room(), releasedMessages)
  assert.equal(delivery.stages[1].released, true)
  assert.equal(delivery.stages[1].accepted, true)
  assert.equal(delivery.summary.passed, true)
  assert.equal(delivery.trace.stages[1].released, true)
})

test('the vision block only says who judges and what failed to load', () => {
  const current = room({
    previews: [{
      stage: 1,
      evidenceId: 'e1',
      path: '/tmp/a.png',
      audit: { blank: false },
      missing: ['https://cdn.example.com/app.css', 'https://cdn.example.com/app.js'],
    }],
  })
  const delivery = buildDelivery(current, messages)
  // 验收员的图片能力不进交付卡：视觉效果要么机器核对，要么人看，事实只留这两件。
  assert.deepEqual(delivery.vision, { needed: true, judgedBy: null, unloaded: 2 })
})

test('the delivery says whether a person or the machine judges the image', () => {
  const build = outcomes => buildDelivery(room({
    plan: { contract: { outcomes } },
    stages: [
      { title: '对齐', kind: 'decision', state: 'passed' },
      {
        title: '实现',
        kind: 'deliverable',
        state: 'passed',
        deliverable: '鸟图完整',
        clauseIds: outcomes.map(item => item.id),
        packages: [{ files: ['assets/bird.png'], clauseIds: outcomes.map(item => item.id) }],
      },
    ],
    previews: [{ stage: 1, evidenceId: 'e1', path: '/tmp/a.png', audit: { blank: false } }],
  }), messages)
  const machine = build([{ id: 'out', statement: '鸟图完整', acceptance: { kind: 'evidence', visual: true, examples: [{ input: '看图', expect: '完整' }] } }])
  assert.equal(machine.vision.judgedBy, 'machine')
  const human = build([{ id: 'out', statement: '鸟图完整', acceptance: { kind: 'judgment', visual: true, why: '人看' } }])
  assert.equal(human.vision.judgedBy, 'human')
  const mixed = build([
    { id: 'out', statement: '鸟图完整', acceptance: { kind: 'evidence', visual: true, examples: [{ input: '看图', expect: '完整' }] } },
    { id: 'human', statement: '风格合适', acceptance: { kind: 'judgment', visual: true, why: '人看' } },
  ])
  assert.equal(mixed.vision.judgedBy, 'mixed')
})


test('a visual judgment from an earlier stage still asks the person', () => {
  const outcomes = [{ id: 'look', statement: '风格合适', acceptance: { kind: 'judgment', visual: true, why: '人看' } }]
  const current = room({
    plan: { contract: { outcomes } },
    stages: [
      { title: '对齐', kind: 'decision', state: 'passed' },
      { title: '设计', kind: 'deliverable', state: 'passed', clauseIds: ['look'], packages: [{ files: ['a.svg'], clauseIds: ['look'] }] },
      { title: '实现', kind: 'deliverable', state: 'passed' },
    ],
    previews: [{ stage: 2, evidenceId: 'e2', path: '/tmp/a.png', audit: { blank: false } }],
  })
  const produced = [
    { id: 'e1', kind: 'evidence', seq: 1, ts: 1, meta: { stage: 1, kind: 'result' } },
    { id: 'v1', kind: 'verdict', authorId: 'verifier', seq: 2, ts: 2, meta: { stage: 1, pass: true, evidenceId: 'e1' } },
    { id: 'e2', kind: 'evidence', seq: 3, ts: 3, meta: { stage: 2, kind: 'result' } },
    { id: 'v2', kind: 'verdict', authorId: 'verifier', seq: 4, ts: 4, meta: { stage: 2, pass: true, evidenceId: 'e2' } },
  ]
  // 最后一步没有视觉要求，但整轮有：交付卡仍要请人看，不能因为只看最后一步就漏掉。
  assert.equal(buildDelivery(current, produced).vision.judgedBy, 'human')
})

test('a human visual requirement is surfaced even when no preview was captured', () => {
  const outcomes = [{ id: 'look', statement: '风格合适', acceptance: { kind: 'judgment', visual: true, why: '人看' } }]
  const current = room({
    plan: { contract: { outcomes } },
    stages: [
      { title: '对齐', kind: 'decision', state: 'passed' },
      { title: '设计', kind: 'deliverable', state: 'passed', clauseIds: ['look'], packages: [{ files: ['a.svg'], clauseIds: ['look'] }] },
    ],
  })
  const produced = [
    { id: 'e1', kind: 'evidence', seq: 1, ts: 1, meta: { stage: 1, kind: 'result' } },
    { id: 'v1', kind: 'verdict', authorId: 'verifier', seq: 2, ts: 2, meta: { stage: 1, pass: true, evidenceId: 'e1' } },
  ]
  // 图没渲染出来，不代表人不用看；交付卡仍要说明这一步的视觉结果由人判断。
  assert.equal(buildDelivery(current, produced).vision.judgedBy, 'human')
})

test('a delivery reads its proof line from the check receipts', () => {
  const receipts = [{
    id: 'cr-1',
    deliveryId: 'e1',
    origin: 'delivered',
    clauseIds: [],
    command: 'node verify.mjs',
    status: 'passed',
    exit: 0,
    durationMs: 9,
    baselineStatus: 'failed',
    at: 12,
  }]
  const delivery = buildDelivery(room({ receipts }), messages)
  assert.equal(delivery.stages[1].proof.entry, 'node verify.mjs')
  assert.equal(delivery.stages[1].proof.status, 'verified')
  assert.equal(delivery.stages[1].proof.weak, false)
  assert.deepEqual(delivery.receipts, receipts)
})

test('a result carries the hosts the round actually reached', () => {
  const egress = [
    { host: 'api.deepseek.com', port: 443, verdict: 'allowed', count: 9 },
    { host: 'example.com', port: 80, verdict: 'denied', count: 1 },
  ]
  const withEgress = messages.map(message => (
    message.id === 'e1' ? { ...message, meta: { ...message.meta, egress } } : message
  ))
  const delivery = buildDelivery(room(), withEgress)
  assert.deepEqual(delivery.stages[1].results[0].egress, egress)
  // 没有记录就是空，不补想象。
  assert.deepEqual(buildDelivery(room(), messages).stages[1].results[0].egress, [])
})

test('a result carries its turn and output hashes for the repro bundle', () => {
  const facts = messages.map(message => (
    message.id === 'e1'
      ? {
        ...message,
        meta: {
          ...message.meta,
          turnId: 'turn-1',
          outputs: [{ path: 'src/a.js', bytes: 10, sha256: 'a'.repeat(64) }],
        },
      }
      : message
  ))
  const delivery = buildDelivery(room(), facts)
  assert.equal(delivery.stages[1].results[0].turnId, 'turn-1')
  assert.deepEqual(delivery.stages[1].results[0].outputs, [{ path: 'src/a.js', bytes: 10, sha256: 'a'.repeat(64) }])
  assert.deepEqual(delivery.stages[1].results[0].outputsSkipped, [])
  assert.equal(delivery.stages[1].results[0].outputsOmitted, 0)
  assert.deepEqual(delivery.stages[0].results, [])
})

test('denials reported in the room are carried as boundary facts', () => {
  const withFacts = messages.concat([
    { id: 'd1', kind: 'system', turnId: 'turn-1', text: '被运行限制挡住：试过读 /Users/x/.ssh/id_ed25519', meta: { kind: 'denial', operation: 'file-read-data', target: '/Users/x/.ssh/id_ed25519' } },
  ])
  const delivery = buildDelivery(room(), withFacts)
  assert.deepEqual(delivery.denials.map(fact => fact.id), ['d1'])
  assert.equal(delivery.denials[0].operation, 'file-read-data')
  assert.equal(delivery.denials[0].turnId, 'turn-1')
})

test('a delivery without denials carries none', () => {
  assert.deepEqual(buildDelivery(room(), messages).denials, [])
})

test('the delivery card keeps goal, commands, files, verdicts and commit', () => {
  const delivery = buildDelivery(room(), messages)
  assert.equal(delivery.goal, '保存后刷新仍生效')
  assert.equal(delivery.name, '保存后刷新仍生效')
  assert.equal(delivery.commit, 'abcdef123456')
  assert.deepEqual(delivery.stages[1].results[0].changedFiles, ['src/a.js'])
  assert.deepEqual(delivery.changedFiles, ['src/a.js'])
  assert.equal(delivery.stages[1].verdicts[0].pass, true)
  assert.equal(delivery.stages[1].proof.status, 'verified')
  assert.equal(delivery.evidenceCount, 1)
  assert.equal(delivery.kind, 'text')
})

test('a reworked stage keeps only the verdicts on the current result', () => {
  const reworked = [
    { id: 'e1', kind: 'evidence', seq: 1, ts: 10, meta: { stage: 1, kind: 'result', changedFiles: ['src/a.js'] } },
    { id: 'v1', kind: 'verdict', authorId: 'verifier', seq: 2, ts: 11, text: 'REJECT', meta: { stage: 1, pass: false, evidenceId: 'e1' } },
    { id: 'rw', kind: 'rework', seq: 3, ts: 12, meta: { stage: 1 } },
    { id: 'e2', kind: 'evidence', seq: 4, ts: 13, meta: { stage: 1, kind: 'result', changedFiles: ['src/a.js'] } },
    { id: 'v2', kind: 'verdict', authorId: 'verifier', seq: 5, ts: 14, text: 'PASS', meta: { stage: 1, pass: true, evidenceId: 'e2' } },
  ]
  const delivery = buildDelivery(room(), reworked)
  assert.deepEqual(delivery.stages[1].verdicts.map(verdict => verdict.id), ['v2'])
  assert.equal(delivery.stages[1].verdicts[0].pass, true)
})

test('a promise room titles the card by period instead of the standing goal', () => {
  const delivery = buildDelivery(room({
    promise: { text: '每周整理 5 个项目', status: 'active' },
    completedAt: Date.UTC(2026, 10, 24, 12, 0),
  }), messages)
  assert.match(delivery.name, /^本期 · \d+月\d+日$/)
  assert.equal(delivery.goal, '保存后刷新仍生效')
})

test('the delivery keeps the room usage and its unknown state', () => {
  const reported = buildDelivery(room({
    usage: { turns: 2, tokens: { input: 10, output: 5 }, costMicroUsd: 4200, costStatus: 'reported' },
  }), messages)
  assert.equal(reported.usage.costStatus, 'reported')
  assert.equal(reported.usage.costMicroUsd, 4200)
  const unknown = buildDelivery(room({ usage: { turns: 1, costMicroUsd: 0, costStatus: 'unknown' } }), messages)
  assert.equal(unknown.usage.costStatus, 'unknown')
  assert.equal(buildDelivery(room(), messages).usage, null)
})

test('a room event only carries a delivery card after completion', () => {
  assert.equal(presentRoom(room({ state: 'active', workRound: null }), messages).delivery, null)
  assert.equal(presentRoom(room(), messages).delivery.goal, '保存后刷新仍生效')
})

test('result evidence stays out of the check list and artifacts stay in the workspace', () => {
  const delivery = buildDelivery(room({
    repoPath: '/tmp/room',
    worktrees: { worker: '/tmp/room/worker' },
  }), [
    { id: 'm1', kind: 'evidence', seq: 1, ts: 10, meta: { stage: 1, kind: 'result' } },
    { id: 'a1', kind: 'activity', seq: 2, ts: 11, meta: { stage: 1, artifacts: [
      { path: '/tmp/room/worker/logo/logo.svg', bytes: 10 },
      { path: '/tmp/outside/MEMORY.md', bytes: 20 },
    ] } },
  ])
  assert.equal(delivery.stages[1].results.length, 1)
  assert.deepEqual(delivery.artifacts.map(artifact => artifact.path), ['/tmp/room/worker/logo/logo.svg'])
  assert.equal(delivery.artifacts[0].relativePath, 'logo/logo.svg')
  assert.equal(delivery.artifacts[0].kind, 'image')
  assert.equal(delivery.kind, 'image')
  assert.equal(delivery.workspacePath, '/tmp/room')
})

test('a delivery with different result shapes is mixed', () => {
  const delivery = buildDelivery(room({ repoPath: '/tmp/room' }), [
    { id: 'a1', kind: 'activity', ts: 11, meta: { stage: 1, artifacts: [
      { path: '/tmp/room/report.md', bytes: 10 },
      { path: '/tmp/room/shot.png', bytes: 20 },
    ] } },
  ])
  assert.equal(delivery.kind, 'mixed')
  assert.deepEqual(delivery.artifacts.map(artifact => artifact.kind), ['document', 'image'])
})

test('a demo delivery drops the sample prefix and carries artifact content', () => {
  const delivery = buildDelivery(room({ demo: true, name: '示例：发布前检查清单' }), [
    { id: 'a1', kind: 'activity', ts: 11, meta: { stage: 1, artifacts: [
      { path: 'RELEASE_CHECKLIST.md', bytes: 5, content: '- [ ] 检查' },
    ] } },
  ])
  assert.equal(delivery.name, '发布前检查清单')
  assert.equal(delivery.sample, true)
  assert.equal(delivery.artifacts[0].kind, 'document')
  assert.equal(delivery.kind, 'document')
  assert.equal(delivery.artifacts[0].content, '- [ ] 检查')
})

test('a real delivery does not send artifact content to the card', () => {
  const delivery = buildDelivery(room({ repoPath: '/tmp/room' }), [
    { id: 'a1', kind: 'activity', ts: 11, meta: { stage: 1, artifacts: [
      { path: '/tmp/room/RELEASE_CHECKLIST.md', bytes: 5, content: '- [ ] 检查' },
    ] } },
  ])
  assert.equal(delivery.artifacts[0].content, undefined)
})

test('a result carries its changed files into the delivery card', () => {
  const delivery = buildDelivery(room(), [
    { id: 'm1', kind: 'evidence', seq: 1, ts: 10, meta: { stage: 1, kind: 'result', files: ['NOTES.md'], changedFiles: ['NOTES.md'] } },
  ])
  assert.deepEqual(delivery.stages[1].results[0].changedFiles, ['NOTES.md'])
  assert.deepEqual(delivery.changedFiles, ['NOTES.md'])
})

test('delivery verdicts print roster names, not base names', () => {
  const withRoster = room({
    members: [{ id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-verifier', name: 'Verifierf0d790' } }],
  })
  const delivery = buildDelivery(withRoster, messages)
  assert.equal(delivery.memberNames.verifier, '验收员')
})

test('delivery trace links clauses to stage, evidence, verdict and rework count', () => {
  const withContract = room({
    plan: {
      contract: {
        revision: 3,
        hash: 'sha256:contract',
        outcomes: [{ id: 'c1', statement: '保存后刷新仍生效', observable: '刷新后仍在' }],
      },
    },
    stages: [
      { title: '对齐', kind: 'decision', state: 'passed' },
      { title: '实现', kind: 'deliverable', state: 'passed', clauseIds: ['c1'] },
    ],
  })
  const linked = [
    // 重做线在前：交付追溯只认这条线之后的证据和判定。
    { id: 'r1', kind: 'rework', seq: 1, meta: { stage: 1 } },
    {
      id: 'e1',
      kind: 'evidence',
      seq: 2,
      meta: {
        stage: 1, kind: 'result', assignmentId: 'as-1', obligationId: 'obl-1',
        contractRevision: 3, viewHash: 'sha256:view', changedFiles: ['src/a.js'],
      },
    },
    { id: 'v1', kind: 'verdict', seq: 3, meta: { stage: 1, pass: true, evidenceId: 'e1' } },
  ]
  const trace = traceOfDelivery(withContract, linked)
  assert.equal(trace.contractRevision, 3)
  assert.equal(trace.stages[1].assignmentId, 'as-1')
  assert.equal(trace.stages[1].obligationId, 'obl-1')
  assert.equal(trace.stages[1].viewHash, 'sha256:view')
  assert.equal(trace.stages[1].ncrCount, 1)
  assert.equal(trace.stages[1].passed, true)
  assert.deepEqual(trace.clauses, [{
    id: 'c1',
    statement: '保存后刷新仍生效',
    observable: '刷新后仍在',
    stages: [1],
    passed: true,
  }])
  // 完成态读快照，不再随消息重算。
  const snapshot = { contractRevision: 3, clauses: [], stages: [] }
  assert.equal(buildDelivery(room({ deliverySnapshot: snapshot }), linked).trace, snapshot)
})

test('the delivery trace is a manifest: candidate, outputs, sources, receipts, verdicts and commit', () => {
  const manifestRoom = room({
    inputs: {
      groups: ['g1'],
      files: [{ inputId: 'g1', name: 'a.png', mime: 'image/png', sha256: 'hash-a', path: '/local/a.png' }],
    },
    plan: {
      contract: {
        revision: 3,
        hash: 'sha256:contract',
        outcomes: [{ id: 'c1', statement: '保存后刷新仍生效', observable: '刷新后仍在' }],
      },
    },
    stages: [
      { title: '对齐', kind: 'decision', state: 'passed' },
      { title: '实现', kind: 'deliverable', state: 'passed', clauseIds: ['c1'] },
    ],
  })
  const linked = [
    {
      id: 'e1',
      kind: 'evidence',
      seq: 1,
      meta: {
        stage: 1,
        kind: 'result',
        candidate: 'candidate-sha',
        assignmentId: 'as-1',
        obligationId: 'obl-1',
        contractRevision: 3,
        changedFiles: ['src/a.js'],
        outputs: [{ path: 'src/a.js', sha256: 'a'.repeat(64), bytes: 10 }],
        sources: { skills: ['lodge-build@1'], mcp: ['gate@1'] },
        grant: {
          work: 'read-write',
          network: 'none',
          backend: 'mxc',
          sandbox: 'seatbelt',
          policyHash: 'p1',
        },
      },
    },
    {
      id: 'v1',
      kind: 'verdict',
      authorId: 'verifier',
      seq: 2,
      meta: {
        stage: 1,
        pass: true,
        evidenceId: 'e1',
        verifier: 'verifier',
        contractRevision: 3,
        judgment: { decision: 'pass', reason: '核对过' },
      },
    },
  ]
  const events = [
    {
      type: 'check.receipt',
      payload: {
        id: 'cr1',
        deliveryId: 'e1',
        clauseIds: ['c1'],
        status: 'passed',
        origin: 'contract',
        command: 'node check.mjs',
        vacuous: false,
        mutationStatus: 'killed',
        baselineStatus: 'failed',
        artifactSetHash: 'sha256:set',
        contractRevision: 3,
      },
    },
    { type: 'check.receipt', payload: { id: 'cr-old', deliveryId: 'e0', clauseIds: ['c1'], status: 'failed' } },
  ]
  const trace = traceOfDelivery(manifestRoom, linked, { events, completedAt: 1234, commit: 'abcdef' })
  assert.equal(trace.manifestVersion, 1)
  assert.equal(trace.roomId, 'room-1')
  assert.equal(trace.roundId, 'round-1')
  assert.equal(trace.goal, '保存后刷新仍生效')
  assert.equal(trace.stages[1].candidate, 'candidate-sha')
  assert.deepEqual(trace.stages[1].outputs, [{ path: 'src/a.js', sha256: 'a'.repeat(64), bytes: 10 }])
  assert.deepEqual(trace.stages[1].sources, { skills: ['lodge-build@1'], mcp: ['gate@1'] })
  assert.equal(trace.stages[1].grant.backend, 'mxc')
  assert.equal(trace.stages[1].verdicts[0].verifier, 'verifier')
  assert.equal(trace.stages[1].verdicts[0].pass, true)
  assert.equal(trace.stages[1].verdicts[0].contractRevision, 3)
  assert.deepEqual(trace.receipts.map(item => item.id), ['cr1'])
  assert.deepEqual(trace.artifacts, [{ path: 'src/a.js', sha256: 'a'.repeat(64), bytes: 10 }])
  assert.deepEqual(trace.inputs, [{ inputId: 'g1', name: 'a.png', mime: 'image/png', sha256: 'hash-a' }])
  assert.equal(trace.completedAt, 1234)
  assert.equal(trace.commit, 'abcdef')
})

test('the manifest sums what the delivery cost, per engine and model', () => {
  const trace = traceOfDelivery(room(), messages, {
    events: [
      { type: 'turn.accounted', payload: { engine: 'claude', vendor: 'claude', model: 'sonnet', tokens: { input: 100, output: 20 }, costMicroUsd: 1500, costStatus: 'reported' } },
      { type: 'turn.accounted', payload: { engine: 'pi', vendor: 'pi', tokens: { input: 50, output: 5 }, costMicroUsd: null, costStatus: 'unknown' } },
      { type: 'turn.accounted', payload: { engine: 'claude', vendor: 'claude', model: 'sonnet', tokens: { input: 10, output: 2 }, costMicroUsd: 500, costStatus: 'reported' } },
    ],
  })
  assert.deepEqual(trace.accounting.engines, ['claude', 'pi'])
  assert.deepEqual(trace.accounting.models, ['sonnet'])
  assert.deepEqual(trace.accounting.tokens, { input: 160, output: 27 })
  // 三笔都没有明确标“未报”，按已报计；没报的时刻是 unknown，不拿 0 冒充。
  assert.equal(trace.accounting.tokensStatus, 'reported')
  // 有一笔没报费用：合计只算报过的，状态是 partial，不把未知当 0。
  assert.equal(trace.accounting.costMicroUsd, 2000)
  assert.equal(trace.accounting.costStatus, 'partial')
  assert.equal(trace.accounting.turns, 3)
})

test('the manifest says whether the review was independent and whether a person must sample', () => {
  // 高风险 + 同源：照实要求人抽查，不把同源记成独立复核。
  const sameVendor = traceOfDelivery(room({
    independence: 'none',
    workRound: { id: 'round-1', status: 'completed', highRisk: true },
  }), messages, { events: [] })
  assert.deepEqual(sameVendor.review, {
    independence: 'none',
    label: '同源复核',
    highRisk: true,
    highRiskObligations: 0,
    humanSampleRequired: true,
  })
  const crossVendor = traceOfDelivery(room({
    independence: 'vendor',
    workRound: { id: 'round-1', status: 'completed', highRisk: true },
  }), messages, { events: [] })
  assert.equal(crossVendor.review.humanSampleRequired, false)
  assert.equal(crossVendor.review.label, '独立复核')
})
