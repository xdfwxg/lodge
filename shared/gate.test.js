import test from 'node:test'
import assert from 'node:assert/strict'
import { amendAcceptancesOf, claimIdOf, gateRefusalsOf, gateSubmissionOf, isGateToolName, rewindRequestOf, resumeRequestOf, stopRequestOf, workSubmissionOf } from './gate.js'
import { judgmentFromGate } from './judgment.js'

const verdict = overrides => ({
  name: 'mcp__lodge_gate__submit_verdict',
  input: JSON.stringify({
    decision: 'PASS',
    reason: '文件内容和检查都对',
    outsideDiff: '无',
    coverage: [{ item: '文件内容正确', evidence: '读了文件并运行检查' }],
    ...overrides,
  }),
})

test('a work submission is the last valid submit_work call, and only that', () => {
  const calls = [
    { name: 'mcp__lodge_gate__submit_work', input: '{"summary":"旧","files":["a.txt"]}' },
    { name: 'mcp__lodge_gate__submit_work', input: '{"summary":"新","files":["b.txt"]}' },
    { name: 'mcp__lodge_gate__submit_plan', input: '{"plan":{"stages":[]}}' },
  ]
  assert.deepEqual(workSubmissionOf(calls), { summary: '新', files: ['b.txt'], outcomes: [] })
  // 执行官认领的契约要求：去重、丢空值；没写就是没有认领。
  assert.deepEqual(
    workSubmissionOf([{
      name: 'mcp__lodge_gate__submit_work',
      input: '{"summary":"交了","files":["a.txt"],"outcomes":["c1"," c1 ","",3]}',
    }]),
    { summary: '交了', files: ['a.txt'], outcomes: ['c1'] },
  )
  // 被工具拒掉的调用不是提交。
  assert.equal(workSubmissionOf([{ name: 'mcp__lodge_gate__submit_work', ok: false, input: '{"summary":"x","files":["a"]}' }]), null)
  // 缺文件或缺摘要都不算交回。
  assert.equal(workSubmissionOf([{ name: 'mcp__lodge_gate__submit_work', input: '{"summary":"x","files":[]}' }]), null)
  assert.equal(workSubmissionOf([{ name: 'mcp__lodge_gate__submit_work', input: '{"summary":"  ","files":["a"]}' }]), null)
  assert.equal(workSubmissionOf([]), null)
})

test('the claim id travels with the claim and the work submission', () => {
  const claim = {
    name: 'mcp__lodge_gate__claim_task',
    input: '{"claimId":"as-1","next":"写文件","files":["a.txt"]}',
  }
  const work = {
    name: 'mcp__lodge_gate__submit_work',
    input: '{"claimId":"as-1","summary":"交了","files":["a.txt"]}',
  }
  assert.equal(claimIdOf([claim]), 'as-1')
  assert.equal(workSubmissionOf([work]).claimId, 'as-1')
  // 认领没带 id、或被拒：没有归属身份。
  assert.equal(claimIdOf([{ name: 'mcp__lodge_gate__claim_task', input: '{"next":"x","files":["a"]}' }]), '')
  assert.equal(claimIdOf([{ ...claim, ok: false }]), '')
})

test('an example longer than the limit is refused instead of cut', () => {
  const call = input => ({ name: 'mcp__lodge_gate__amend_acceptance', input: JSON.stringify(input) })
  const long = `node -e "${'x'.repeat(600)}"`
  const result = amendAcceptancesOf([call({ outcomeId: 'c1', kind: 'evidence', examples: [{ input: long, expect: 'ok' }] })])
  assert.match(result.errors[0], /太长/)
  assert.match(result.errors[0], /脚本/)
  assert.deepEqual(result.amendments, [])
})

test('an amended example that cannot tell “remove” from “replace with -” is refused', () => {
  const call = input => ({ name: 'mcp__lodge_gate__amend_acceptance', input: JSON.stringify(input) })
  const result = amendAcceptancesOf([call({
    outcomeId: 'c6',
    kind: 'evidence',
    examples: [{ input: 'Hello,  World!!', expect: 'hello-world' }],
  })])
  assert.match(result.errors[0], /区分不了“删掉”和“换成 -”/)
  assert.deepEqual(result.amendments, [])
})

test('an amended example is taken as written; the platform answers with a run, not a reading', () => {
  const call = input => ({ name: 'mcp__lodge_gate__amend_acceptance', input: JSON.stringify(input) })
  const amended = amendAcceptancesOf([call({
    outcomeId: 'c1',
    kind: 'evidence',
    examples: [{ input: 'node tools/check.mjs', expect: '退出码 0' }],
  })])
  assert.deepEqual(amended.errors, [])
  assert.equal(amended.amendments[0].acceptance.examples[0].expect, '退出码 0')
})

test('every amendment in one planner turn lands; the last one for an outcome wins', () => {
  const call = input => ({ name: 'mcp__lodge_gate__amend_acceptance', input: JSON.stringify(input) })
  const result = amendAcceptancesOf([
    call({ outcomeId: 'c1', kind: 'judgment', why: '人看' }),
    call({ outcomeId: 'c2', kind: 'judgment', why: '没有命令' }),
    call({ outcomeId: 'c1', kind: 'evidence', examples: [{ input: 'node check.mjs', expect: 'ok' }] }),
  ])
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.amendments.map(item => item.outcomeId), ['c1', 'c2'])
  assert.equal(result.amendments[0].acceptance.kind, 'evidence')
  assert.equal(result.amendments[1].acceptance.why, '没有命令')
})

test('one malformed amendment does not drop the valid ones', () => {
  const call = input => ({ name: 'mcp__lodge_gate__amend_acceptance', input: JSON.stringify(input) })
  const result = amendAcceptancesOf([
    call({ outcomeId: 'c1', kind: 'judgment', why: '人看' }),
    call({ outcomeId: '', kind: 'judgment', why: '缺 id' }),
  ])
  assert.deepEqual(result.amendments.map(item => item.outcomeId), ['c1'])
  assert.match(result.errors[0], /outcomeId/)
})

test('a gate verdict arrives without parsing the reply text', () => {
  const judgment = gateSubmissionOf([verdict()], {
    stage: 1,
    evidenceId: 'ev-1',
    actorId: 'verifier',
    at: 12,
  })
  assert.equal(judgment.type, 'verdict')
  assert.equal(judgment.decision, 'pass')
  assert.equal(judgment.reason, '文件内容和检查都对')
  assert.equal(judgment.source, 'gate')
  assert.equal(judgment.stage, 1)
  assert.equal(judgment.evidenceId, 'ev-1')
  assert.equal(judgment.actorId, 'verifier')
  assert.equal(judgment.at, 12)
})

test('findings and object inputs keep the same contract', () => {
  const judgment = gateSubmissionOf([{
    name: 'submit_verdict',
    input: {
      decision: 'REJECT',
      reason: '缺少日志',
      findings: [{
        title: '没有运行记录',
        severity: 'major',
        evidence: 'log.txt 不存在',
        check: 'npm test 会因为没有日志失败',
      }],
    },
  }], { type: 'verdict' })
  assert.equal(judgment.decision, 'reject')
  assert.deepEqual(judgment.findings, [{
    title: '没有运行记录',
    severity: 'major',
    evidence: 'log.txt 不存在',
    check: 'npm test 会因为没有日志失败',
  }])
})

test('a REJECT with no checked finding is not a verdict', () => {
  const input = {
    decision: 'REJECT',
    reason: '再改改',
    findings: [{ title: '命名可以更好', severity: 'minor' }],
  }
  assert.equal(gateSubmissionOf([{ name: 'submit_verdict', input }], { type: 'verdict' }), null)
  assert.equal(judgmentFromGate({ type: 'verdict', input }), null)
})

test('the last valid submission wins and malformed calls are skipped', () => {
  const judgment = gateSubmissionOf([
    verdict({
      decision: 'REJECT',
      reason: '旧结论',
      findings: [{ title: '旧问题', severity: 'major', check: '旧检查会失败' }],
    }),
    { name: 'mcp__lodge_gate__submit_verdict', input: '{not json' },
    verdict({ decision: 'PASS', reason: '新结论' }),
  ], { type: 'verdict' })
  assert.equal(judgment.decision, 'pass')
  assert.equal(judgment.reason, '新结论')
})

test('a call the gate refused is not a submission, even when its input looks complete', () => {
  const refused = { ...verdict(), ok: false, output: JSON.stringify({ isError: true, content: [] }) }
  assert.equal(gateSubmissionOf([refused], { type: 'verdict' }), null)
  // 同回合先被拒、后改对：只认改对的那一次。
  const judgment = gateSubmissionOf([refused, verdict({ reason: '补齐后重交' })], { type: 'verdict' })
  assert.equal(judgment.reason, '补齐后重交')
})

test('the gate refusal keeps the tool’s own words', () => {
  const output = JSON.stringify({
    isError: true,
    content: [{ type: 'text', text: 'PASS 要写一条 diff 之外的风险；没有就写「无」。' }],
  })
  const refusals = gateRefusalsOf([
    { name: 'mcp__lodge_gate__submit_verdict', input: '{}', ok: false, output },
    { name: 'mcp__lodge_gate__submit_verdict', input: '{}', ok: true, output: '{}' },
    { name: 'bash', input: '{}', ok: false, output: '{"error":"nope"}' },
    { name: 'submit_decision', input: '{}', ok: false, output: '方案不完整' },
  ], { type: 'verdict' })
  assert.deepEqual(refusals, [{
    tool: 'mcp__lodge_gate__submit_verdict',
    text: 'PASS 要写一条 diff 之外的风险；没有就写「无」。',
  }])
})

test('a planner decision accepts Chinese anchors and fills actionRequired', () => {
  const judgment = gateSubmissionOf([{
    name: 'mcp__lodge_gate__submit_decision',
    input: JSON.stringify({ decision: '交给人', reason: '权限只能你定' }),
  }], { type: 'planner' })
  assert.equal(judgment.type, 'planner')
  assert.equal(judgment.decision, 'human')
  assert.equal(judgment.actionRequired, '权限只能你定')
})

test('a verdict submission is not reused as a planner decision', () => {
  assert.equal(gateSubmissionOf([verdict()], { type: 'planner' }), null)
  assert.equal(gateSubmissionOf([], { type: 'verdict' }), null)
  assert.equal(gateSubmissionOf(null), null)
})

test('the base activity label with a single underscore is recognized', () => {
  const judgment = gateSubmissionOf([{
    name: 'lodge_gate_submit_verdict',
    input: JSON.stringify({
      decision: 'PASS',
      reason: 'base label',
      outsideDiff: '无',
      coverage: [{ item: 'base label', evidence: '读了文件' }],
    }),
  }], { type: 'verdict' })
  assert.equal(judgment.source, 'gate')
  assert.equal(judgment.decision, 'pass')
})

test('a PASS gate submission without an outside risk is not accepted', () => {
  assert.equal(gateSubmissionOf([verdict({ outsideDiff: '' })], { type: 'verdict' }), null)
  assert.equal(gateSubmissionOf([{
    name: 'mcp__lodge_gate__submit_verdict',
    input: JSON.stringify({ decision: 'PASS', reason: '缺风险' }),
  }], { type: 'verdict' }), null)
})

test('another MCP server cannot submit a room judgment', () => {
  assert.equal(gateSubmissionOf([{
    name: 'mcp__other__submit_verdict',
    input: JSON.stringify({ decision: 'PASS', reason: 'not ours' }),
  }], { type: 'verdict' }), null)
})

test('only the lodge_gate tool names are recognized by the permission bridge', () => {
  assert.equal(isGateToolName('lodge_gate:submit_verdict'), true)
  assert.equal(isGateToolName('lodge_gate_submit_decision'), true)
  assert.equal(isGateToolName('mcp__lodge_gate__submit_verdict'), true)
  assert.equal(isGateToolName('Allow lodge_gate:submit_verdict?'), true)
  assert.equal(isGateToolName('mcp__other__submit_verdict'), false)
  assert.equal(isGateToolName('submit_verdict'), false)
  assert.equal(isGateToolName('mcp__other__lodge_gate__stop_round'), false)
  assert.equal(isGateToolName('mcp__other__lodge_gate__submit_verdict'), false)
})

test('another MCP cannot spoof stop, rewind or resume calls', () => {
  assert.equal(stopRequestOf([{ name: 'mcp__other__lodge_gate__stop_round', input: '{"reason":"停"}' }]), null)
  assert.equal(rewindRequestOf([{ name: 'mcp__other__lodge_gate__rewind_stage', input: '{"stage":1,"note":"回去"}' }]), null)
  assert.equal(resumeRequestOf([{ name: 'mcp__other__lodge_gate__resume_round', input: '{}' }]), null)
})

test('a planner rewind request is 1-based and needs a note', () => {
  assert.deepEqual(
    rewindRequestOf([{
      name: 'mcp__lodge_gate__rewind_stage',
      input: JSON.stringify({ stage: 2, note: '方向错了' }),
    }]),
    { stage: 1, note: '方向错了' },
  )
  assert.equal(rewindRequestOf([{
    name: 'mcp__lodge_gate__rewind_stage',
    input: JSON.stringify({ stage: 0, note: '方向错了' }),
  }]), null)
  assert.equal(rewindRequestOf([{
    name: 'mcp__lodge_gate__rewind_stage',
    input: JSON.stringify({ stage: 1, note: ' ' }),
  }]), null)
})

test('gate judgments need a recognized decision and a reason', () => {
  assert.equal(judgmentFromGate({ type: 'verdict', input: { decision: 'maybe', reason: 'x' } }), null)
  assert.equal(judgmentFromGate({ type: 'verdict', input: { decision: 'PASS', reason: '   ' } }), null)
  assert.equal(judgmentFromGate({ type: 'verdict', input: null }), null)
})

import { askDecisionOf, askQuestionOf } from './gate.js'

test('a planner ask_decision becomes a structured card', () => {
  const ask = askDecisionOf([{
    name: 'ask_decision',
    input: {
      question: '走哪条路？',
      reason: '会影响结果',
      options: [
        { id: 'keep-local', title: '保留本地', effect: '不覆盖刚改的内容' },
        { id: 'take-remote', title: '用远端', effect: '当前页回到远端版本' },
      ],
      recommended: 'keep-local',
      reversible: true,
    },
  }], { id: 'decision-1', roomId: 'room-1', roundId: 'round-1', stage: 0 })
  assert.equal(ask.id, 'decision-1')
  assert.equal(ask.question, '走哪条路？')
  assert.equal(ask.options.length, 2)
  assert.equal(ask.recommended, 'keep-local')
  assert.equal(ask.reversible, true)
})

test('a planner ask_question becomes one paused question', () => {
  const question = askQuestionOf([{
    name: 'mcp__lodge_gate__ask_question',
    input: { question: '上次说的版式是哪一版？' },
  }], { at: 10 })
  assert.deepEqual(question, { text: '上次说的版式是哪一版？', at: 10 })
  assert.equal(askQuestionOf([{ name: 'ask_question', input: { question: '  ' } }]), null)
})

test('a planner stop request carries one reason', () => {
  assert.deepEqual(
    stopRequestOf([{ name: 'mcp__lodge_gate__stop_round', input: JSON.stringify({ reason: '用户说停下' }) }]),
    { reason: '用户说停下' },
  )
  assert.equal(stopRequestOf([{ name: 'mcp__lodge_gate__stop_round', input: { reason: '  ' } }]), null)
  assert.equal(stopRequestOf([{ name: 'mcp__lodge_gate__submit_verdict', input: { reason: 'x' } }]), null)
})

test('a planner resume request is recognised by tool name', () => {
  assert.notEqual(resumeRequestOf([{ name: 'mcp__lodge_gate__resume_round', input: '{}' }]), null)
  assert.equal(resumeRequestOf([{ name: 'mcp__lodge_gate__stop_round', input: '{}' }]), null)
})

test('executor-written outcome ids are normalized like the contract ids', () => {
  const submission = workSubmissionOf([{
    name: 'mcp__lodge_gate__submit_work',
    input: JSON.stringify({
      summary: '交了',
      files: ['a.txt'],
      outcomes: ['C1', 'c-2'],
      proof: { kind: 'command', entry: 'npm test', steps: [{ run: 'npm test', outcomes: ['C1'] }] },
    }),
  }])
  assert.deepEqual(submission.outcomes, ['c1', 'c-2'])
  assert.deepEqual(submission.proof, { version: 1, kind: 'command', entry: 'npm test', steps: [{ run: 'npm test', outcomes: ['c1'] }] })
})

test('a work submission carries command proof and unsupported evidence', () => {
  const command = workSubmissionOf([{
    name: 'mcp__lodge_gate__submit_work',
    input: JSON.stringify({ summary: '交了', files: ['a.txt'], proof: { kind: 'command', entry: 'npm test' } }),
  }])
  assert.equal(command.proof.entry, 'npm test')
  const visual = workSubmissionOf([{
    name: 'mcp__lodge_gate__submit_work',
    input: JSON.stringify({ summary: '交了', files: ['a.txt'], proof: { kind: 'visual', summary: '截图' } }),
  }])
  assert.equal(visual.proof.kind, 'visual')
  assert.equal(visual.proof.summary, '截图')
})
