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
  assert.deepEqual(response.result.tools.map(tool => tool.name), ['submit_verdict', 'submit_decision', 'submit_work', 'submit_plan', 'adjust_member_model', 'amend_acceptance', 'ask_decision', 'ask_question', 'rewind_stage', 'stop_round', 'resume_round', 'request_scope'])
  assert.equal(GATE_TOOLS[0].inputSchema.required.includes('reason'), true)
})

test('a check command beyond the limit is refused with a way to shorten it', () => {
  const tooLong = `node -e "${'x'.repeat(1200)}"`
  const response = handleMessage({
    jsonrpc: '2.0', id: 21, method: 'tools/call',
    params: {
      name: 'submit_work',
      arguments: { summary: '交回', files: ['a.png'], checks: [{ outcomeId: 'c3', command: tooLong }] },
    },
  })
  assert.equal(response.result.isError, true)
  const text = response.result.content.map(item => item.text).join('\n')
  assert.match(text, /太长/)
  assert.match(text, /脚本/)
})

test('a check command may be long enough for a real comparison', () => {
  // 300 字会把像素级比对逼成“交不回来”；一条检查命令给到 1000 字。
  const long = `node -e "${'console.log(1);'.repeat(40)}"`
  assert.ok(long.length > 300 && long.length < 1000)
  const response = handleMessage({
    jsonrpc: '2.0', id: 20, method: 'tools/call',
    params: {
      name: 'submit_work',
      arguments: { summary: '交回', files: ['a.png'], checks: [{ outcomeId: 'c3', command: long }] },
    },
  })
  assert.equal(response.result?.isError, undefined)
  assert.equal(response.result.structuredContent.ok, true)
})

test('a check that is red on the executor\'s own delivery is refused in the same turn', () => {
  // 真房连续两轮：检查读不存在的字段 / 把期望写反，复核时红了才退回，白烧一整轮。
  const response = handleMessage({
    jsonrpc: '2.0', id: 17, method: 'tools/call',
    params: {
      name: 'submit_work',
      arguments: { summary: '交回', files: ['a.txt'], checks: [{ outcomeId: 'c1', command: 'test -f definitely-not-here.txt' }] },
    },
  })
  assert.equal(response.result.isError, true)
  assert.match(response.result.content[0].text, /在你自己的交付上是红的/)
  assert.match(response.result.content[0].text, /退出码 1/)
})

test('a check that passes on the delivery is accepted', () => {
  const response = handleMessage({
    jsonrpc: '2.0', id: 16, method: 'tools/call',
    params: {
      name: 'submit_work',
      arguments: { summary: '交回', files: ['a.txt'], checks: [{ outcomeId: 'c1', command: 'echo ok' }] },
    },
  })
  assert.equal(response.result.isError, undefined)
  assert.equal(response.result.structuredContent.kind, 'work')
})

test('a check command the shell cannot parse is refused in the same turn', () => {
  const response = handleMessage({
    jsonrpc: '2.0', id: 19, method: 'tools/call',
    params: {
      name: 'submit_work',
      arguments: { summary: '交回', files: ['a.txt'], checks: [{ outcomeId: 'c1', command: 'grep -c "hello a.txt' }] },
    },
  })
  assert.equal(response.result.isError, true)
  assert.match(response.result.content[0].text, /检查命令写错了/)
  assert.match(response.result.content[0].text, /syntax error|unexpected|unterminated/i)
})

test('a contract example the shell cannot parse is refused in the same turn', () => {
  const response = handleMessage({
    jsonrpc: '2.0', id: 18, method: 'tools/call',
    params: { name: 'submit_plan', arguments: {
      contract: {
        outcomes: [{ id: 'run', statement: '能跑', observable: '命令退出码为 0', acceptance: { kind: 'evidence', examples: [{ input: 'echo $(foo', expect: 'x' }] } }],
        boundaries: ['只改 src/run.js'],
        nonGoals: ['不做界面'],
      },
      plan: {
        stages: [{
          title: '实现',
          deliverable: 'src/run.js 能跑',
          clauseIds: ['run'],
          packages: [{ title: '实现', files: ['src/run.js'], clauseIds: ['run'] }],
        }],
      },
      crew: { executors: [{ engine: 'claude-cli', model: 'x' }] },
    } },
  })
  assert.equal(response.result.isError, true)
  assert.match(response.result.content[0].text, /例子写错了/)
  assert.match(response.result.content[0].text, /syntax error|unexpected|unterminated/i)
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

test('a verdict can cite the platform visual check', () => {
  const response = handleMessage({
    jsonrpc: '2.0',
    id: 31,
    method: 'tools/call',
    params: {
      name: 'submit_verdict',
      arguments: { decision: 'PASS', reason: '画面层次正常', outsideDiff: '无', visual: { seen: false }, coverage: [{ item: '画面层次正常', evidence: '看了平台截图和像素检查' }] },
    },
  })
  assert.deepEqual(response.result.structuredContent.visual, { seen: false })
})

test('a verdict cannot attach numbers while claiming it did not see', () => {
  const response = handleMessage({
    jsonrpc: '2.0',
    id: 32,
    method: 'tools/call',
    params: {
      name: 'submit_verdict',
      arguments: { decision: 'PASS', reason: '画面层次正常', outsideDiff: '无', visual: { seen: false, colors: 50, contrast: 255 }, coverage: [{ item: '画面层次正常', evidence: '看了平台截图和像素检查' }] },
    },
  })
  assert.equal(response.result.isError, true)
  assert.match(response.result.content[0].text, /seen:false/)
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

test('a PASS without a coverage table is refused', () => {
  const response = handleMessage({
    jsonrpc: '2.0',
    id: 35,
    method: 'tools/call',
    params: { name: 'submit_verdict', arguments: { decision: 'PASS', reason: '都过了', outsideDiff: '无' } },
  })
  assert.equal(response.result.isError, true)
  assert.match(response.result.content[0].text, /coverage/)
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

test('a malformed visual field is refused', () => {
  const response = handleMessage({
    jsonrpc: '2.0',
    id: 32,
    method: 'tools/call',
    params: { name: 'submit_verdict', arguments: { decision: 'PASS', reason: 'x', outsideDiff: '无', visual: { colors: 3 }, coverage: [{ item: 'x', evidence: '读了文件' }] } },
  })
  assert.equal(response.result.isError, true)
  assert.match(response.result.content[0].text, /seen/)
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
          packages: [{ title: '实现', files: ['src/run.js'], clauseIds: ['run'] }],
        }],
      },
      crew: { executors: [{ engine: 'claude-cli', model: 'x' }], verifiers: [{ engine: 'pi', model: 'y' }] },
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
          packages: [{ title: '实现', files: ['src/run.js'], clauseIds: ['run'] }],
        }],
      },
      crew: { executors: [{ engine: 'claude-cli', model: 'x' }], verifiers: [{ engine: 'pi', model: 'y' }] },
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
      }],
    }] },
    crew: {
      executors: [{ engine: 'claude', model: 'claude-sonnet-5', name: '执行官' }],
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
    } },
  })
  assert.equal(valid.result.structuredContent.decision.options.length, 2)
  assert.equal(valid.result.structuredContent.decision.recommended, 'keep-local')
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

test('a PASS that misses a contract requirement is refused in the same turn', () => {
  // 复核上下文写在验收员自己的副本里；gate 当场核对，模型在同一个回合里补齐。
  const dir = mkdtempSync(join(tmpdir(), 'lodge-gate-context-'))
  mkdirSync(join(dir, '.crew'), { recursive: true })
  writeFileSync(join(dir, '.crew', 'gate-context.json'), JSON.stringify({
    stage: 0,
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

test('submit_work echoes contract examples that do not match the delivery', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-gate-examples-'))
  const cwd = process.cwd()
  try {
    mkdirSync(join(dir, '.crew'), { recursive: true })
    writeFileSync(join(dir, '.crew', 'gate-context.json'), JSON.stringify({
      stage: 1,
      requirements: [
        { id: 'c1', statement: '打印 ok', examples: [{ input: 'printf "ok\\n"', expect: 'ok' }] },
        { id: 'c2', statement: '打印 no', examples: [{ input: 'printf "no\\n"', expect: 'ok' }] },
      ],
    }))
    process.chdir(dir)
    const response = handleMessage({
      jsonrpc: '2.0', id: 30, method: 'tools/call',
      params: {
        name: 'submit_work',
        arguments: { summary: '交回', files: ['a.txt'], outcomes: ['c1', 'c2'] },
      },
    })
    // 例子对不上不拦交回：例子可能本来就写错了，改它的是规划师。
    assert.equal(response.result.isError, undefined)
    const text = response.result.content.map(item => item.text).join('\n')
    assert.match(text, /1 条对不上/)
    assert.match(text, /\[c2\]/)
    assert.match(text, /期望：ok/)
    assert.match(text, /实际：no/)
    assert.match(text, /交给规划师/)
  } finally {
    process.chdir(cwd)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('submit_work says so when the contract examples all match', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-gate-examples-'))
  const cwd = process.cwd()
  try {
    mkdirSync(join(dir, '.crew'), { recursive: true })
    writeFileSync(join(dir, '.crew', 'gate-context.json'), JSON.stringify({
      stage: 1,
      requirements: [{ id: 'c1', statement: '打印 ok', examples: [{ input: 'printf "ok\\n"', expect: 'ok' }] }],
    }))
    process.chdir(dir)
    const response = handleMessage({
      jsonrpc: '2.0', id: 31, method: 'tools/call',
      params: { name: 'submit_work', arguments: { summary: '交回', files: ['a.txt'], outcomes: ['c1'] } },
    })
    assert.equal(response.result.isError, undefined)
    const text = response.result.content.map(item => item.text).join('\n')
    assert.match(text, /契约例子 1\/1 对上/)
  } finally {
    process.chdir(cwd)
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
