import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GATE_TOOLS, handleMessage } from './mcp-server.js'

test('the gate server speaks the minimal MCP handshake', () => {
  const response = handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  })
  assert.equal(response.result.protocolVersion, '2025-06-18')
  assert.equal(response.result.serverInfo.name, 'lodge-gate')
  assert.deepEqual(response.result.capabilities, { tools: { listChanged: false } })
})

test('the gate server lists the judgment tools and the planner rewind tool', () => {
  const response = handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  // 没有这一回合的能力信封、也没有成员环境时，渲染工具不冒充可用。
  assert.deepEqual(response.result.tools.map(tool => tool.name), ['submit_verdict', 'submit_decision', 'submit_work', 'claim_task', 'submit_plan', 'amend_acceptance', 'ask_decision', 'ask_question', 'rewind_stage', 'stop_round', 'resume_round', 'request_scope'])
  assert.equal(GATE_TOOLS[0].inputSchema.required.includes('reason'), true)
  // actionRequired 是规划决定字段，不属于验收判定；留在 schema 里会把模型带偏。
  assert.equal('actionRequired' in GATE_TOOLS[0].inputSchema.properties, false)
  assert.match(GATE_TOOLS[0].description, /outsideDiff/)
})



test('submit_plan describes explicit per-package executor references', () => {
  const tool = GATE_TOOLS.find(item => item.name === 'submit_plan')
  assert.match(tool.description, /crew\.executors 是本轮执行官名单/)
  assert.match(tool.description, /每个工作包的 executor 填名单里某位执行官的 id/)
  assert.match(tool.description, /顺序阶段可以复用同一位或换一位/)
  const stage = tool.inputSchema.properties.plan.properties.stages.items
  assert.ok(stage.properties.packages.items.required.includes('executor'))
  const executor = tool.inputSchema.properties.crew.properties.executors.items
  assert.deepEqual(executor.required, ['id', 'engine'])
})

test('checks are no longer submitted separately; they live in submit_work proof', () => {
  const response = handleMessage({
    jsonrpc: '2.0', id: 17, method: 'tools/call',
    params: {
      name: 'submit_work',
      arguments: { summary: '交回', files: ['a.txt'], checks: [{ outcomeId: 'c1', command: 'true' }] },
    },
  })
  assert.equal(response.result.isError, true)
  assert.match(response.result.content[0].text, /proof/)
  assert.match(response.result.content[0].text, /outcomes/)
})




test('a work submission is accepted with a summary and files, refused without them', () => {
  const ok = handleMessage({
    jsonrpc: '2.0',
    id: 21,
    method: 'tools/call',
    params: { name: 'submit_work', arguments: { summary: '写入 hello.txt', files: ['hello.txt'] } },
  })
  assert.equal(ok.result.structuredContent.ok, true)
  assert.equal(ok.result.structuredContent.kind, 'work')
  assert.equal(typeof ok.result.structuredContent.submissionId, 'string')

  const missingFiles = handleMessage({
    jsonrpc: '2.0',
    id: 22,
    method: 'tools/call',
    params: { name: 'submit_work', arguments: { summary: '写入 hello.txt', files: [] } },
  })
  assert.equal(missingFiles.result.isError, true)
  assert.match(missingFiles.result.content[0].text, /files/)

  const missingSummary = handleMessage({
    jsonrpc: '2.0',
    id: 23,
    method: 'tools/call',
    params: { name: 'submit_work', arguments: { summary: '  ', files: ['hello.txt'] } },
  })
  assert.equal(missingSummary.result.isError, true)
})

test('submit_work carries command proof and marks unsupported kinds', () => {
  const command = handleMessage({
    jsonrpc: '2.0', id: 18, method: 'tools/call',
    params: {
      name: 'submit_work',
      arguments: { summary: '交回', files: ['a.txt'], proof: { kind: 'command', entry: 'npm test', steps: [{ run: 'npm test', outcomes: ['c1'] }] } },
    },
  })
  assert.equal(command.result.isError, undefined)
  assert.equal(command.result.structuredContent.proof.kind, 'command')
  assert.equal(command.result.structuredContent.proofSupported, true)

  const visual = handleMessage({
    jsonrpc: '2.0', id: 19, method: 'tools/call',
    params: {
      name: 'submit_work',
      arguments: { summary: '交回', files: ['a.txt'], proof: { kind: 'visual', summary: '截图在附件里' } },
    },
  })
  assert.equal(visual.result.isError, undefined)
  assert.equal(visual.result.structuredContent.proofSupported, false)
  assert.match(visual.result.content[0].text, /验收员或人/)
})

test('submit_work checks package claims and proof coverage in the same turn', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-gate-work-scope-'))
  mkdirSync(join(dir, '.crew'), { recursive: true })
  writeFileSync(join(dir, '.crew', 'gate-context.json'), JSON.stringify({
    stage: 0,
    claim: { files: ['a.txt'], dispatchId: 'as-1', outcomes: ['c1', 'c2'] },
    requirements: [
      { id: 'c1', statement: '导出能用', acceptanceKind: 'evidence' },
      { id: 'c2', statement: '说明清楚', acceptanceKind: 'judgment' },
    ],
  }))
  writeFileSync(join(dir, '.crew', 'claim.json'), JSON.stringify({ claimId: 'as-1', dispatchId: 'as-1', stage: 0, files: ['a.txt'] }))
  const previous = process.cwd()
  process.chdir(dir)
  try {
    const call = args => handleMessage({
      jsonrpc: '2.0', id: 24, method: 'tools/call',
      params: { name: 'submit_work', arguments: args },
    })
    const missingClaim = call({
      summary: '交了', files: ['a.txt'], claimId: 'as-1', outcomes: ['c1'],
      proof: { kind: 'command', entry: 'node check.mjs', steps: [{ run: 'node check.mjs', outcomes: ['c1'] }] },
    })
    assert.equal(missingClaim.result.isError, true)
    assert.match(missingClaim.result.content[0].text, /要求认领：c2/)
    const missingProof = call({
      summary: '交了', files: ['a.txt'], claimId: 'as-1', outcomes: ['c1', 'c2'],
      proof: { kind: 'command', entry: 'node check.mjs', steps: [] },
    })
    assert.equal(missingProof.result.isError, true)
    assert.match(missingProof.result.content[0].text, /还没有平台能跑的检查：c1/)
    const ok = call({
      summary: '交了', files: ['a.txt'], claimId: 'as-1', outcomes: ['c1', 'c2'],
      proof: { kind: 'command', entry: 'node check.mjs', steps: [{ run: 'node check.mjs', outcomes: ['c1'] }] },
    })
    assert.equal(ok.result.isError, undefined)
  } finally {
    process.chdir(previous)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a verdict call echoes a structured result', () => {
  const response = handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'submit_verdict',
      arguments: {
        decision: 'REJECT',
        reason: '缺少日志',
        findings: [{ title: '没有运行记录', severity: 'major', check: 'npm test 会因为没有日志失败' }],
      },
    },
  })
  assert.equal(response.result.isError, undefined)
  assert.equal(response.result.structuredContent.decision, 'REJECT')
  assert.equal(response.result.structuredContent.reason, '缺少日志')
})

test('a REJECT without a checked blocker is refused', () => {
  const response = handleMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'submit_verdict',
      arguments: {
        decision: 'REJECT',
        reason: '有几个小问题',
        findings: [{ title: '命名可以更好', severity: 'minor' }],
      },
    },
  })
  assert.equal(response.result.isError, true)
  assert.match(response.result.content[0].text, /带 check 的 blocker\/major/)
})

test('a PASS without an outside-diff risk is refused', () => {
  const response = handleMessage({
    jsonrpc: '2.0',
    id: 33,
    method: 'tools/call',
    params: { name: 'submit_verdict', arguments: { decision: 'PASS', reason: '都过了' } },
  })
  assert.equal(response.result.isError, true)
  assert.match(response.result.content[0].text, /diff 之外/)
})

test('a PASS without covering a requirement that needs the verifier is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-gate-coverage-'))
  mkdirSync(join(dir, '.crew'), { recursive: true })
  writeFileSync(join(dir, '.crew', 'gate-context.json'), JSON.stringify({
    stage: 0,
    review: true,
    requirements: [{ id: 'goal', statement: '目标可以跑' }],
  }))
  const previous = process.cwd()
  process.chdir(dir)
  try {
    const response = handleMessage({
      jsonrpc: '2.0',
      id: 35,
      method: 'tools/call',
      params: { name: 'submit_verdict', arguments: { decision: 'PASS', reason: '都过了', outsideDiff: '无' } },
    })
    assert.equal(response.result.isError, true)
    assert.match(response.result.content[0].text, /覆盖表还差/)
    const incomplete = handleMessage({
      jsonrpc: '2.0',
      id: 36,
      method: 'tools/call',
      params: {
        name: 'submit_verdict',
        arguments: { decision: 'PASS', reason: '都过了', outsideDiff: '无', coverage: [{ item: '目标可以跑' }] },
      },
    })
    assert.equal(incomplete.result.isError, true)
  } finally {
    process.chdir(previous)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a PASS may omit coverage when no requirement needs the verifier', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-gate-coverage-empty-'))
  mkdirSync(join(dir, '.crew'), { recursive: true })
  writeFileSync(join(dir, '.crew', 'gate-context.json'), JSON.stringify({
    stage: 0,
    review: true,
    requirements: [{ id: 'look', statement: '风格合适', needsYou: false }],
  }))
  const previous = process.cwd()
  process.chdir(dir)
  try {
    // 整步都是人判视觉：验收员没有要覆盖的条款，不能逼它编一条假 coverage。
    const response = handleMessage({
      jsonrpc: '2.0',
      id: 37,
      method: 'tools/call',
      params: { name: 'submit_verdict', arguments: { decision: 'PASS', reason: '文字和检查都核过', outsideDiff: '无', coverage: [] } },
    })
    assert.notEqual(response.result.isError, true)
  } finally {
    process.chdir(previous)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a PASS echoes the outside-diff risk', () => {
  const response = handleMessage({
    jsonrpc: '2.0',
    id: 34,
    method: 'tools/call',
    params: { name: 'submit_verdict', arguments: { decision: 'PASS', reason: '都过了', outsideDiff: '并发下没有锁', coverage: [{ item: '目标可以跑', evidence: '运行了 npm test' }] } },
  })
  assert.equal(response.result.structuredContent.outsideDiff, '并发下没有锁')
})

test('an invalid verdict is refused without breaking the connection', () => {
  const response = handleMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'submit_verdict', arguments: { decision: 'MAYBE', reason: 'x' } },
  })
  assert.equal(response.result.isError, true)
  assert.match(response.result.content[0].text, /通过 \/ 不通过/)
})

test('a Chinese verdict maps to the tool decision', () => {
  const response = handleMessage({
    jsonrpc: '2.0',
    id: 41,
    method: 'tools/call',
    params: {
      name: 'submit_verdict',
      arguments: {
        decision: '不通过',
        reason: '缺测试',
        findings: [{ title: '缺测试', severity: 'major', check: 'npm test 没有覆盖新分支' }],
      },
    },
  })
  assert.equal(response.result.isError, undefined)
  assert.equal(response.result.structuredContent.decision, 'REJECT')
})

test('a plan needs a stage, an executor and a verifier', () => {
  const ok = handleMessage({
    jsonrpc: '2.0', id: 500, method: 'tools/call',
    params: { name: 'submit_plan', arguments: {
      contract: {
        outcomes: [{ id: 'run', statement: '能跑', observable: '命令退出码为 0', acceptance: { kind: 'evidence', example: { input: 'a b', expect: 'a-b' } } }],
        boundaries: ['只改 src/run.js'],
        nonGoals: ['不做界面'],
      },
      plan: {
        stages: [{
          title: '实现',
          deliverable: 'src/run.js 能跑',
          clauseIds: ['run'],
          packages: [{ title: '实现', files: ['src/run.js'], clauseIds: ['run'], executor: 'main' }],
        }],
      },
      crew: { executors: [{ id: 'main', engine: 'claude-cli', model: 'x' }], verifiers: [{ engine: 'pi', model: 'y' }] },
    } },
  })
  assert.equal(ok.result.isError, undefined)
  assert.equal(ok.result.structuredContent.kind, 'plan')
  const missing = handleMessage({
    jsonrpc: '2.0', id: 501, method: 'tools/call',
    params: { name: 'submit_plan', arguments: { plan: { done: ['x'], stages: [{ title: 'a' }] }, crew: { executors: [] } } },
  })
  assert.equal(missing.result.isError, true)
})

test('submit_plan refuses missing, unknown, duplicated or unused executor references synchronously', () => {
  const call = (packages, executors) => handleMessage({
    jsonrpc: '2.0', id: 503, method: 'tools/call',
    params: { name: 'submit_plan', arguments: {
      contract: {
        outcomes: [{ id: 'run', statement: '能跑', observable: '命令退出码为 0', acceptance: { kind: 'evidence', example: { input: 'a b', expect: 'a-b' } } }],
        boundaries: ['只改 src/run.js'],
        nonGoals: ['不做界面'],
      },
      plan: { stages: [{ title: '实现', deliverable: 'src/run.js 能跑', clauseIds: ['run'], packages }] },
      crew: { executors },
    } },
  })
  const packageOf = executor => ({
    title: '实现', files: ['src/run.js'], clauseIds: ['run'], ...(executor === undefined ? {} : { executor }),
  })
  assert.match(JSON.stringify(call([packageOf()], [{ id: 'main', engine: 'claude' }]).result.content), /没有 executor/)
  assert.match(JSON.stringify(call([packageOf('ghost')], [{ id: 'main', engine: 'claude' }]).result.content), /没有的执行官/)
  const duplicated = call(
    [packageOf('main'), { title: '另一个', files: ['src/b.js'], clauseIds: ['run'], executor: 'main' }],
    [{ id: 'main', engine: 'claude' }, { id: 'extra', engine: 'pi' }],
  )
  assert.equal(duplicated.result.isError, true)
  assert.match(JSON.stringify(duplicated.result.content), /同一阶段一位执行官只能做一个包/)
  const unused = call([packageOf('main')], [{ id: 'main', engine: 'claude' }, { id: 'extra', engine: 'pi' }])
  assert.match(JSON.stringify(unused.result.content), /没有分到任何工作包/)
})

test('a plan that leaves a contract clause uncovered is refused synchronously', () => {
  const result = handleMessage({
    jsonrpc: '2.0', id: 502, method: 'tools/call',
    params: { name: 'submit_plan', arguments: {
      contract: {
        outcomes: [
          { id: 'run', statement: '能跑', observable: '命令退出码为 0', acceptance: { kind: 'evidence', example: { input: 'a b', expect: 'a-b' } } },
          { id: 'docs', statement: '有说明', observable: 'README 有一节', acceptance: { kind: 'judgment', why: '读 README' } },
        ],
        boundaries: ['只改 src/run.js'],
        nonGoals: ['不做界面'],
      },
      plan: {
        stages: [{
          title: '实现',
          deliverable: 'src/run.js 能跑',
          clauseIds: ['run', 'docs'],
          packages: [{ title: '实现', files: ['src/run.js'], clauseIds: ['run'], executor: 'main' }],
        }],
      },
      crew: { executors: [{ id: 'main', engine: 'claude-cli', model: 'x' }], verifiers: [{ engine: 'pi', model: 'y' }] },
    } },
  })
  // 规划师在同一个回合里就能看到拒绝，不必等平台回头再说。
  assert.equal(result.result.isError, true)
  assert.match(JSON.stringify(result.result.content ?? ''), /没有落到工作包|docs/)
})

test('a successful plan keeps its full arguments even when the activity preview is cut', () => {
  const args = {
    contract: {
      outcomes: [
        { id: 'title-size-28', statement: '标题 28px', observable: '.title 的 font-size 为 28px', acceptance: { kind: 'evidence', example: { input: 'a b', expect: 'a-b' } } },
        { id: 'figure-radius-8', statement: '图区 8px 圆角', observable: '.figure 有 8px 圆角', acceptance: { kind: 'judgment', why: '看样式块' } },
        { id: 'others-unchanged', statement: '其余不变', observable: '其余样式与结构不变', acceptance: { kind: 'judgment', why: '对比改动前后的样式块' } },
      ],
      boundaries: ['只改 draft/report.html 的样式块'],
      nonGoals: ['不改结构'],
      assumptions: ['圆角指直接写在 .figure 规则上'],
    },
    plan: { stages: [{
      title: '改字号与圆角',
      deliverable: '两条 CSS 生效，其余不变',
      clauseIds: ['title-size-28', 'figure-radius-8', 'others-unchanged'],
      packages: [{
        title: '更新 report.html',
        files: ['draft/report.html'],
        clauseIds: ['title-size-28', 'figure-radius-8', 'others-unchanged'],
        executor: 'main',
      }],
    }] },
    crew: {
      executors: [{ id: 'main', engine: 'claude', model: 'claude-sonnet-5', name: '执行官' }],
      verifiers: [{ engine: 'pi', model: 'deepseek/deepseek-flash', name: '验收员' }],
    },
  }
  const response = handleMessage({
    jsonrpc: '2.0', id: 502, method: 'tools/call',
    params: { name: 'submit_plan', arguments: args },
  })
  assert.equal(response.result.isError, undefined)
  // 提交号只是这次调用的标记：全量入参由基座随回合回执带回，服务端不再落文件。
  const id = response.result.structuredContent.submissionId
  assert.match(id, /^[0-9a-f-]{36}$/)
})

test('a planner decision accepts the Chinese anchor', () => {
  const response = handleMessage({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'submit_decision', arguments: { decision: '交给人', reason: '权限只能你定' } },
  })
  assert.equal(response.result.structuredContent.decision, 'human')
})

test('a planner decision can carry structured human options', () => {
  const response = handleMessage({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: {
      name: 'submit_decision',
      arguments: {
        decision: 'human',
        reason: '两条路都能收，你定',
        options: [
          { id: 'accept', title: '接受当前版本', detail: '写清未证实项', action: 'accept' },
          { id: 'retry', title: '补齐材料', detail: '再查一次', action: 'rework' },
        ],
      },
    },
  })
  assert.equal(response.result.structuredContent.options.length, 2)
  assert.equal(response.result.structuredContent.options[0].action, 'accept')
  assert.equal(response.result.structuredContent.options[1].action, 'rework')
})

test('a planner can ask to rewind a stage by number', () => {
  const response = handleMessage({
    jsonrpc: '2.0',
    id: 51,
    method: 'tools/call',
    params: { name: 'rewind_stage', arguments: { stage: 2, note: '用户说第二步方向错了' } },
  })
  assert.equal(response.result.structuredContent.stage, 2)
  assert.equal(response.result.structuredContent.note, '用户说第二步方向错了')
})

test('a planner can stop the round with a reason', () => {
  const response = handleMessage({
    jsonrpc: '2.0',
    id: 52,
    method: 'tools/call',
    params: { name: 'stop_round', arguments: { reason: '用户说停下' } },
  })
  assert.equal(response.result.structuredContent.ok, true)
  assert.equal(response.result.structuredContent.reason, '用户说停下')
  const empty = handleMessage({
    jsonrpc: '2.0',
    id: 53,
    method: 'tools/call',
    params: { name: 'stop_round', arguments: { reason: '  ' } },
  })
  assert.equal(empty.result.isError, true)
})

test('a planner can resume a stopped round', () => {
  const response = handleMessage({
    jsonrpc: '2.0',
    id: 54,
    method: 'tools/call',
    params: { name: 'resume_round', arguments: {} },
  })
  assert.equal(response.result.structuredContent.ok, true)
})

test('notifications are silent and unknown methods get an error', () => {
  assert.equal(handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }), null)
  const response = handleMessage({ jsonrpc: '2.0', id: 6, method: 'nope' })
  assert.equal(response.error.code, -32601)
})

test('ask_decision returns a structured card and rejects a bad recommendation', () => {
  const valid = handleMessage({
    jsonrpc: '2.0', id: 20, method: 'tools/call',
    params: { name: 'ask_decision', arguments: {
      question: '走哪条路？', reason: '会影响结果',
      options: [
        { id: 'keep-local', title: '保留本地', effect: '不覆盖刚改的内容' },
        { id: 'take-remote', title: '用远端', effect: '当前页回到远端版本' },
      ],
      recommended: 'keep-local',
      reversible: true,
    } },
  })
  assert.equal(valid.result.structuredContent.decision.options.length, 2)
  assert.equal(valid.result.structuredContent.decision.recommended, 'keep-local')
  assert.equal(valid.result.structuredContent.decision.reversible, true)
  const unclassified = handleMessage({
    jsonrpc: '2.0', id: 20, method: 'tools/call',
    params: { name: 'ask_decision', arguments: {
      question: '走哪条路？', reason: '会影响结果',
      options: [
        { id: 'keep-local', title: '保留本地', effect: '不覆盖刚改的内容' },
        { id: 'take-remote', title: '用远端', effect: '当前页回到远端版本' },
      ],
      recommended: 'keep-local',
    } },
  })
  assert.equal(unclassified.result.isError, true)
  const bad = handleMessage({
    jsonrpc: '2.0', id: 21, method: 'tools/call',
    params: { name: 'ask_decision', arguments: {
      question: '走哪条路？', reason: '会影响结果',
      options: [{ id: 'a', title: 'A', effect: 'A 的结果' }, { id: 'b', title: 'B', effect: 'B 的结果' }],
      recommended: 'missing',
    } },
  })
  assert.equal(bad.result.isError, true)
})

test('ask_question carries exactly one question and refuses an empty one', () => {
  const valid = handleMessage({
    jsonrpc: '2.0', id: 22, method: 'tools/call',
    params: { name: 'ask_question', arguments: { question: '上次说的版式是哪一版？' } },
  })
  assert.equal(valid.result.isError, undefined)
  assert.equal(valid.result.structuredContent.kind, 'question')
  assert.equal(valid.result.structuredContent.question, '上次说的版式是哪一版？')
  const bad = handleMessage({
    jsonrpc: '2.0', id: 23, method: 'tools/call',
    params: { name: 'ask_question', arguments: { question: '  ' } },
  })
  assert.equal(bad.result.isError, true)
})

test('a verdict submitted outside a review turn is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-gate-verdict-order-'))
  mkdirSync(join(dir, '.crew'), { recursive: true })
  writeFileSync(join(dir, '.crew', 'gate-context.json'), JSON.stringify({
    stage: 0,
    claim: { files: ['a.txt'], dispatchId: 'as-1' },
    requirements: [],
  }))
  const previous = process.cwd()
  process.chdir(dir)
  try {
    const refused = handleMessage({
      jsonrpc: '2.0', id: 89, method: 'tools/call',
      params: { name: 'submit_verdict', arguments: { decision: '通过', reason: '看过了' } },
    })
    assert.equal(refused.result.isError, true)
    assert.match(refused.result.content[0].text, /不是验收回合/)
  } finally {
    process.chdir(previous)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a PASS that misses a contract requirement is refused in the same turn', () => {
  // 复核上下文写在验收员自己的副本里；gate 当场核对，模型在同一个回合里补齐。
  const dir = mkdtempSync(join(tmpdir(), 'lodge-gate-context-'))
  mkdirSync(join(dir, '.crew'), { recursive: true })
  writeFileSync(join(dir, '.crew', 'gate-context.json'), JSON.stringify({
    stage: 0,
    review: true,
    requirements: [{ id: 'space-to-dash', statement: '空格变成 -' }],
  }))
  const previous = process.cwd()
  process.chdir(dir)
  try {
    const refused = handleMessage({
      jsonrpc: '2.0',
      id: 90,
      method: 'tools/call',
      params: {
        name: 'submit_verdict',
        arguments: {
          decision: '通过',
          reason: '看过了',
          outsideDiff: '无',
          coverage: [{ clauseId: 'myslug', item: '另一件事', evidence: '读了文件' }],
        },
      },
    })
    assert.equal(refused.result.isError, true)
    assert.match(refused.result.content[0].text, /覆盖表还差/)
    assert.match(refused.result.content[0].text, /space-to-dash/)

    // id 自己起名、说的话对得上：算覆盖，当场放行。
    const accepted = handleMessage({
      jsonrpc: '2.0',
      id: 91,
      method: 'tools/call',
      params: {
        name: 'submit_verdict',
        arguments: {
          decision: '通过',
          reason: '看过了',
          outsideDiff: '无',
          coverage: [{ clauseId: 'myslug', item: '空格变成 -', evidence: '跑了例子' }],
        },
      },
    })
    assert.notEqual(accepted.result.isError, true)
  } finally {
    process.chdir(previous)
    rmSync(dir, { recursive: true, force: true })
  }
})



test('a scope request is taken as a shape; the platform decides who may have it', () => {
  const response = handleMessage({
    jsonrpc: '2.0', id: 77, method: 'tools/call',
    params: { name: 'request_scope', arguments: { path: 'test/check.test.js', why: '检查要用它' } },
  })
  assert.equal(response.result.isError, undefined)
  assert.equal(response.result.structuredContent.kind, 'scope')
  assert.equal(response.result.structuredContent.path, 'test/check.test.js')
  // 绝对路径和带 .. 的路径在工具口就拒：放行的必须是仓库里的相对路径。
  for (const path of ['/etc/passwd', '../outside.js']) {
    const refused = handleMessage({
      jsonrpc: '2.0', id: 78, method: 'tools/call',
      params: { name: 'request_scope', arguments: { path } },
    })
    assert.equal(refused.result.isError, true, path)
  }
})

test('a dispatched executor must claim with the dispatch claim id before submitting work', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-gate-claim-'))
  mkdirSync(join(dir, '.crew'), { recursive: true })
  writeFileSync(join(dir, '.crew', 'gate-context.json'), JSON.stringify({
    stage: 0,
    claim: { files: ['a.txt'], dispatchId: 'as-1' },
    requirements: [],
  }))
  const previous = process.cwd()
  process.chdir(dir)
  try {
    const refused = handleMessage({
      jsonrpc: '2.0', id: 901, method: 'tools/call',
      params: { name: 'submit_work', arguments: { summary: '交回', files: ['a.txt'] } },
    })
    assert.equal(refused.result.isError, true)
    assert.match(refused.result.content[0].text, /claim_task/)

    const outside = handleMessage({
      jsonrpc: '2.0', id: 902, method: 'tools/call',
      params: { name: 'claim_task', arguments: { next: '改 b', files: ['b.txt'], claimId: 'as-1' } },
    })
    assert.equal(outside.result.isError, true)
    assert.match(outside.result.content[0].text, /不在这一步的范围内/)

    const wrong = handleMessage({
      jsonrpc: '2.0', id: 903, method: 'tools/call',
      params: { name: 'claim_task', arguments: { next: '写 a.txt', files: ['a.txt'], claimId: 'as-other' } },
    })
    assert.equal(wrong.result.isError, true)
    assert.match(wrong.result.content[0].text, /claimId 对不上/)

    const claimed = handleMessage({
      jsonrpc: '2.0', id: 904, method: 'tools/call',
      params: { name: 'claim_task', arguments: { next: '写 a.txt', files: ['a.txt'], claimId: 'as-1' } },
    })
    assert.equal(claimed.result.structuredContent.kind, 'claim')
    assert.equal(claimed.result.structuredContent.claimId, 'as-1')

    const missing = handleMessage({
      jsonrpc: '2.0', id: 905, method: 'tools/call',
      params: { name: 'submit_work', arguments: { summary: '交回', files: ['a.txt'] } },
    })
    assert.equal(missing.result.isError, true)
    assert.match(missing.result.content[0].text, /claimId/)

    const ok = handleMessage({
      jsonrpc: '2.0', id: 906, method: 'tools/call',
      params: { name: 'submit_work', arguments: { summary: '交回', files: ['a.txt'], claimId: 'as-1' } },
    })
    assert.equal(ok.result.structuredContent.kind, 'work')
  } finally {
    process.chdir(previous)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('submit_work refuses an html deliverable that still depends on external resources', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-gate-offline-'))
  const cwd = process.cwd()
  try {
    writeFileSync(join(dir, 'page.html'), '<link rel="stylesheet" href="https://cdn.example.com/app.css"><img src="photo.png">')
    writeFileSync(join(dir, 'local.html'), '<img src="photo.png">')
    process.chdir(dir)
    const remote = handleMessage({
      jsonrpc: '2.0',
      id: 41,
      method: 'tools/call',
      params: { name: 'submit_work', arguments: { summary: '交回设计稿', files: ['page.html'] } },
    })
    assert.equal(remote.result.isError, true)
    assert.match(remote.result.content[0].text, /离线打开/)
    assert.match(remote.result.content[0].text, /https:\/\/cdn\.example\.com\/app\.css/)

    const local = handleMessage({
      jsonrpc: '2.0',
      id: 42,
      method: 'tools/call',
      params: { name: 'submit_work', arguments: { summary: '交回设计稿', files: ['local.html'] } },
    })
    assert.equal(local.result.structuredContent.ok, true)
  } finally {
    process.chdir(cwd)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('submit_work refuses a proof that reads VCS state before the platform runs it', () => {
  const refused = handleMessage({
    jsonrpc: '2.0',
    id: 43,
    method: 'tools/call',
    params: {
      name: 'submit_work',
      arguments: {
        summary: '交回',
        files: ['a.txt'],
        proof: { kind: 'command', entry: 'npm test', steps: [{ run: 'git status --porcelain' }] },
      },
    },
  })
  assert.equal(refused.result.isError, true)
  assert.match(refused.result.content[0].text, /工作区状态/)

  const accepted = handleMessage({
    jsonrpc: '2.0',
    id: 44,
    method: 'tools/call',
    params: {
      name: 'submit_work',
      arguments: { summary: '交回', files: ['a.txt'], proof: { kind: 'command', entry: 'npm test', steps: [] } },
    },
  })
  assert.equal(accepted.result.structuredContent.ok, true)
})
