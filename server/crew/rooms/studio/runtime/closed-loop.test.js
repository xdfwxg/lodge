import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeRoom, fakeStore } from './live-turn-fixtures.test.js'
import { registerWorkspaceProvider } from '../../../workspace/index.js'
import { setCommandRunner } from '../../../command-runner.js'
import { verificationObligationsOf } from '../acceptance/verification-obligations.js'
import { studioBriefOf } from '../../../../../ui/src/room/studio/brief.js'
import { applyRoundEvents } from '../../../rounds/command.js'
import { passStage } from '../plan/stage-transitions.js'
import { decideComplete } from '../plan/complete-decision.js'
import { traceOfDelivery } from '../delivery/delivery.js'
import { createPlanApplier } from './apply-plan.js'
import { createLiveTurns } from './turns.js'

// 一条确定性闭环：规划师提交方案 → 高风险合同等人批准 → 平台组队开第一步 →
// 执行官回合交回结果 → 复核 → 验收员判定 → 阶段推进 → 完成门 → 交付清单 → 简报。
// 不接模型、不接基座；回合用脚本化的 gate 调用驱动，跑的是与真实房同一份业务代码。
test('a plan opens the crew, the delivery is reviewed and completed, and the brief tells the story', async t => {
  // 平台执行交付证明只走命令端口；测试里用假端口，证明自己仍然要被重跑。
  setCommandRunner(async () => ({ code: 0, stdout: '', timedOut: false }))
  t.after(() => setCommandRunner(null))
  const dir = mkdtempSync(join(tmpdir(), 'lodge-closed-loop-'))
  writeFileSync(join(dir, 'check.mjs'), 'process.exit(0)\n')
  registerWorkspaceProvider('test-closed-loop', {
    capabilities: () => ({ vcs: 'none' }),
    isolatedCopy: () => ({ path: dir }),
    removeIsolatedCopy: () => {},
    changes: async () => ({ files: ['src/a.js'], diff: '' }),
    head: () => 'head-1',
    manifest: () => ['src/a.js'],
  })
  const room = makeRoom({
    goal: '把导出按钮做出来',
    leadMemberId: 'planner',
    stages: [{ title: '目标对齐', kind: 'decision', spine: true, state: 'active' }],
    workers: [],
    repoPath: dir,
    workspace: { provider: 'test-closed-loop' },
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-planner', name: 'Planner' } },
    ],
  })
  const store = fakeStore(room)
  // 真实 store 给每条消息一个递增 seq；回合/重做线都靠它排序，假 store 也补上。
  const appendMessage = store.appendMessage
  store.appendMessage = (roomId, message) => appendMessage(roomId, {
    seq: (store.messages.at(-1)?.seq ?? 0) + 1,
    ...message,
  })
  // 轮次写入和真实 store 同形：命令层只认 updateRound，改完同步 top-level 投影。
  store.updateRound = (_roomId, mutate) => {
    const view = store.current.workRound
    if (view === null || view === undefined) return null
    const change = mutate(view)
    if (change === null) return null
    store.current.stages = view.stages ?? store.current.stages
    store.current.plan = view.plan ?? store.current.plan
    return store.current
  }
  store.current.workRound = {
    id: 'round-1',
    status: 'active',
    stages: store.current.stages,
    plan: null,
    updatedAt: Date.now(),
  }
  const instances = [
    { id: 'claude', engine: 'claude', name: 'Claude', available: true, models: { default: 'x', options: ['x'] }, capabilities: { approvalReview: true, tools: true, contracts: true } },
    { id: 'pi', engine: 'pi', name: 'Pi', available: true, models: { default: 'y', options: ['y'] }, capabilities: { approvalReview: true, tools: true, contracts: true } },
  ]
  let memberCount = 0
  const memberAdd = {
    add: async (current, body) => {
      const id = `${body.role}-${(memberCount += 1)}`
      const instance = instances.find(item => item.id === body.engine)
      current.members.push({
        id,
        name: body.name === '' ? id : body.name,
        role: body.role,
        roleKind: body.role === 'worker' ? 'executor' : 'verifier',
        body: { engine: body.engine, model: instance?.models?.default ?? '', ref: `bot-${id}` },
      })
      // 每个成员都要有自己的工作副本：派发和复核都从这里读文件。
      current.worktrees[id] = dir
      return { ok: true, body: { memberId: id } }
    },
  }
  const engine = {
    instances: async () => instances,
    readiness: async () => ({ state: 'ok', sandbox: 'on', capabilities: { backend: 'seatbelt', version: 1 }, sandboxBackend: 'seatbelt' }),
  }
  const sent = []
  const advanced = []
  const started = []
  // 阶段推进走真实 reducer：和界面、重放读的是同一份状态。
  const confirmStage = async (roomId, stage) => {
    const current = store.readRoom(roomId)
    const moved = passStage({ stages: structuredClone(current.stages) }, stage, { by: 'system', at: Date.now() })
    if (moved === null) return { ok: false }
    const updated = applyRoundEvents({ store, roomId, events: moved.events })
    if (updated === null) return { ok: false }
    advanced.push(stage)
    return { ok: true }
  }
  const holder = {}
  const live = {
    startStage: async (current, index) => {
      started.push(index)
      // 真正的派发：写交接、开 assignment、把完整任务包发给执行官。
      await holder.turns?.startStage(current, index, { source: 'platform' })
    },
  }
  const applier = createPlanApplier({
    store,
    engine,
    live,
    emit: () => {},
    memberAdd,
    memberRemove: { remove: async () => ({ ok: true }) },
    sendToMember: async (_roomId, memberId, text) => {
      sent.push({ memberId, prompt: text })
      return { messageId: `m${sent.length}` }
    },
  })
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, text) => {
      sent.push({ memberId, prompt: text })
      return { messageId: `m${sent.length}` }
    },
    files: { exists: () => false, read: () => Buffer.from('') },
    runCommand: () => ({ status: 'passed', exit: 0, stdout: 'ok' }),
    applyPlan: applier,
    confirmStage,
  })
  holder.turns = turns
  // 规划师提交方案：真实验证、组队、落轮次、开第一步。
  await applier('room-1', {
    proposal: {
      contract: {
        version: 1,
        outcomes: [
          {
            id: 'c1',
            statement: '导出可用',
            observable: '点导出会下载 CSV',
            acceptance: { kind: 'evidence', visual: false, examples: [{ input: '点导出', expect: '下载 CSV' }] },
          },
          {
            id: 'c2',
            statement: '提示看得懂',
            observable: '出错时说清怎么办',
            acceptance: { kind: 'judgment', why: '靠人读' },
          },
        ],
        boundaries: ['不改其他页面'],
        nonGoals: ['不重做设计'],
      },
      plan: {
        done: ['导出可用'],
        stages: [{
          title: '写导出',
          deliverable: '导出可用',
          clauseIds: ['c1', 'c2'],
          packages: [{ title: '导出', files: ['src/a.js'], clauseIds: ['c1', 'c2'], executor: 'main' }],
        }],
      },
      crew: {
        executors: [{ id: 'main', engine: 'claude', model: 'x', name: '执行官' }],
        verifiers: [{ engine: 'pi', model: 'y', name: '验收员' }],
      },
    },
  })
  const worker = room.members.find(member => member.role === 'worker')
  const verifier = room.members.find(member => member.role === 'verifier')
  assert.ok(worker)
  assert.ok(verifier)
  assert.equal(room.stages[1]?.state, 'active')
  assert.equal(room.plan?.contract?.outcomes?.length, 2)
  // 有一条只能人判断的要求：合同是高风险，停在等人批准；人批了才开工。
  assert.equal(store.current.workRound.contractApproval, 'pending')
  applyRoundEvents({
    store,
    roomId: 'room-1',
    events: [{ type: 'contract.approved', payload: { revision: room.plan.contract.revision } }],
  })
  await turns.startStage(store.readRoom('room-1'), 1, { source: 'platform' })
  // 第一步真的派出去了：执行官拿到完整任务包。
  assert.ok(sent.some(item => item.memberId === worker.id))

  // 执行官回合：交回文件、要求与证明；平台自己跑证明和检查，再开复核。
  turns.trackTool({
    kind: 'activity',
    turnId: 't-work',
    tool: {
      id: 'call-work',
      name: 'mcp__lodge_gate__submit_work',
      input: JSON.stringify({
        summary: '导出了，提示也写好了',
        files: ['src/a.js'],
        outcomes: ['c1', 'c2'],
        proof: { kind: 'command', entry: 'node check.mjs', steps: [{ run: 'node check.mjs', outcomes: ['c1'] }] },
      }),
    },
  })
  await turns.captureTurn({ turnId: 't-work', reply: '已交回', toolCalls: 1, usage: { input: 10, output: 5 } }, worker.body.ref)
  // 结果落账和发起复核是回合收尾的异步效果，等它们落定再断言。
  for (let at = 0; at < 5 && !sent.some(item => item.memberId === verifier.id); at += 1) {
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.equal(sent.some(item => item.memberId === verifier.id), true)
  // 复核进行中：简报能说清这一步和验证账（还没判的那条仍然待判）。
  const midRoom = store.readRoom('room-1')
  const midBrief = studioBriefOf({
    ...midRoom,
    messages: store.readMessages(),
    verification: verificationObligationsOf({ room: midRoom, messages: store.readMessages(), events: store.events }),
    modeCapabilities: { stages: true },
  })
  assert.match(midBrief.step, /写导出/)
  assert.equal(midBrief.counts?.total, 2)

  // 验收员交判定：例子和只能人判断的要求都看过；平台推进到下一步。
  turns.trackTool({
    kind: 'activity',
    turnId: 't-verdict',
    tool: {
      id: 'call-verdict',
      name: 'mcp__lodge_gate__submit_verdict',
      input: JSON.stringify({
        decision: 'PASS',
        reason: '导出和提示都对',
        outsideDiff: '无',
        coverage: [
          { item: '导出可用', evidence: '跑了 node check.mjs' },
          { item: '提示看得懂', evidence: '读了错误提示' },
        ],
        judgments: [{ clauseId: 'c2', decision: 'pass', evidence: '读了提示', evidenceRefs: ['file:src/a.js'] }],
        falsify: [{ command: 'node --test' }],
      }),
    },
  })
  // 验收员亲手看过一个改动文件：平台要求通过前至少有这一次核对。
  turns.trackTool({
    kind: 'activity',
    turnId: 't-verdict',
    tool: { id: 'read-1', name: 'Read', input: JSON.stringify({ file_path: 'src/a.js' }) },
  })
  await turns.captureTurn({ turnId: 't-verdict', reply: '', toolCalls: 2 }, verifier.body.ref)
  const verdict = store.messages.find(message => message.kind === 'verdict')
  assert.equal(verdict?.meta?.pass, true)
  assert.deepEqual(advanced, [1])

  // 同一份事实进简报：这一步、验证账、最新一条已验证事实和谁验的。
  const messages = store.readMessages()
  const verification = verificationObligationsOf({ room, messages, events: store.events })
  const brief = studioBriefOf({
    ...room,
    messages,
    verification,
    modeCapabilities: { stages: true },
  })
  assert.ok(brief)
  assert.equal(brief.counts?.total, 2)
  assert.equal(brief.lastVerified, '导出和提示都对')
  assert.equal(brief.verifiedBy, '验收员')
  assert.ok(brief.obligations.some(item => item.label === '导出可用'))

  // 最后一步过了：完成门读同一份账本，交付清单把这一轮的产物和判定串起来。
  const delivered = store.readRoom('room-1')
  assert.equal(delivered.stages[1].state, 'passed')
  const decision = decideComplete({
    room: delivered,
    assignments: [],
    messages,
    events: store.events,
    capabilities: { vcs: 'none' },
    roomRoot: dir,
    completedAt: 123,
  })
  assert.equal(decision.action, 'finish')
  const manifest = traceOfDelivery(delivered, messages, { events: store.events, completedAt: 123, commit: null })
  assert.equal(manifest.manifestVersion, 1)
  assert.deepEqual(manifest.clauses.map(item => [item.id, item.passed]), [['c1', true], ['c2', true]])
})
