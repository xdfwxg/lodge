import assert from 'node:assert/strict'
import test from 'node:test'
import {
  extractJudgmentJson, gateResultOf, judgmentAnchorOf, judgmentFromGate, judgmentOf, normalizeJudgment, plannerDecisionOf, validateJudgment, verdictDecisionOf, verdictInputError, verdictPassed,
} from './judgment.js'

const verdict = (text, extra = {}) => normalizeJudgment({ type: 'verdict', text, stage: 1, evidenceId: 'e1', actorId: 'v1', ...extra })

test('a leading pass is not turned into reject by a later word', () => {
  assert.equal(normalizeJudgment({ type: 'verdict', text: '通过，没有失败' }).decision, 'pass')
  assert.equal(normalizeJudgment({ type: 'verdict', text: '不通过，缺日志' }).decision, 'reject')
  assert.equal(judgmentAnchorOf('verdict', '通过，没有失败'), 'pass')
})

test('a word that merely starts with a pass word is not a verdict', () => {
  assert.equal(normalizeJudgment({ type: 'verdict', text: '通过率 98%，符合要求。' }).decision, 'reject')
  assert.equal(judgmentAnchorOf('verdict', '通过率 98%，符合要求。'), null)
  assert.equal(judgmentAnchorOf('verdict', '通过：符合要求'), 'pass')
})

test('decision option ids stay unique', () => {
  const out = normalizeJudgment({
    type: 'planner',
    text: [
      'REWORK',
      '```json',
      JSON.stringify({
        reason: '两种改法',
        options: [
          { id: 'A', title: '接受', action: 'accept' },
          { id: 'A', title: '返工', action: 'rework' },
        ],
      }),
      '```',
    ].join('\n'),
  })
  assert.deepEqual(out.options.map(option => option.id), ['A', 'A-2'])
})

test('an uncertain clause is a legal clause decision on a pass', () => {
  // 模型可以说“这条判不了”；不要把它静默丢掉，也不要逼它猜 pass/fail。
  const input = {
    decision: 'pass',
    reason: '其余都过，这条判不了',
    outsideDiff: '无',
    coverage: [],
    judgments: [{ clauseId: 'c3', decision: 'uncertain', evidence: '契约没写从证据怎么判断' }],
  }
  assert.equal(verdictInputError(input), null)
  const out = judgmentFromGate({ type: 'verdict', input, stage: 1, actorId: 'v1' })
  assert.equal(out.decision, 'pass')
  assert.deepEqual(out.judgments.map(item => item.decision), ['uncertain'])
  // 文本兜底走同一张表：中文“拿不准”也认。
  const text = verdict([
    'PASS',
    '```json',
    JSON.stringify({ reason: '判不了', judgments: [{ clauseId: 'c3', decision: '拿不准', evidence: '没有可看的证据' }] }),
    '```',
  ].join('\n'))
  assert.equal(text.judgments[0].decision, 'uncertain')
})

test('a judgment keeps only evidence refs that name a real kind of fact', () => {
  const out = normalizeJudgment({
    type: 'verdict',
    text: [
      'PASS',
      '```json',
      JSON.stringify({
        reason: '通过',
        judgments: [{
          clauseId: 'c1',
          decision: 'pass',
          evidence: '核对过',
          evidenceRefs: ['check:c1', 'file:src/a.js', 'preview:p1', '我把整个项目看了一遍', 'check:c1'],
        }],
      }),
      '```',
    ].join('\n'),
  })
  assert.deepEqual(out.judgments[0].evidenceRefs, ['check:c1', 'file:src/a.js', 'preview:p1'])
})

test('the first line still decides pass or reject', () => {
  assert.equal(verdict('PASS\n看起来没问题').decision, 'pass')
  assert.equal(verdict('**REJECT**\n还缺 beta').decision, 'reject')
  assert.equal(verdict('结论：不通过').decision, 'reject')
  assert.equal(verdict('判定不清').decision, 'reject')
})

test('the json block carries reason, findings and limits', () => {
  const out = verdict([
    'REJECT',
    '```json',
    JSON.stringify({
      reason: '缺 beta',
      findings: [
        { title: 'shared.txt 只有 alpha', severity: 'blocker', evidence: 'cat shared.txt' },
        { title: '没有合并记录', severity: 'weird', evidence: 'git log' },
      ],
    }),
    '```',
  ].join('\n'))
  assert.equal(out.source, 'json')
  assert.equal(out.reason, '缺 beta')
  assert.deepEqual(out.findings, [
    { title: 'shared.txt 只有 alpha', severity: 'blocker', evidence: 'cat shared.txt' },
    { title: '没有合并记录', severity: 'minor', evidence: 'git log' },
  ])
})

test('a missing or malformed json block falls back to the text', () => {
  const out = verdict('PASS 这一版可以\n命令和测试都过了')
  assert.equal(out.decision, 'pass')
  assert.equal(out.source, 'text')
  assert.equal(out.reason, '这一版可以\n命令和测试都过了')
  assert.deepEqual(out.findings, [])

  const broken = verdict('REJECT\n```json\n{not json}\n```')
  assert.equal(broken.source, 'text')
  assert.equal(broken.reason, '')
  assert.equal(broken.decision, 'reject')
})

test('an inline json fence on the first line is parsed too', () => {
  const out = verdict('PASS 可以 ```json {"reason":"ok","findings":[]} ```')
  assert.equal(out.source, 'json')
  assert.equal(out.reason, 'ok')
  assert.equal(out.decision, 'pass')
})

test('the first valid json block wins', () => {
  const out = verdict([
    'PASS',
    '```json',
    '{"reason":"示例"}',
    '```',
    '```json',
    '{"reason":"真正结论"}',
    '```',
  ].join('\n'))
  assert.equal(out.reason, '示例')
  assert.deepEqual(extractJudgmentJson('no block'), null)
})

test('findings are clipped and invalid entries dropped', () => {
  const out = verdict(`PASS\n\`\`\`json\n${JSON.stringify({
    reason: 'r',
    findings: [
      { title: '', severity: 'blocker' },
      { title: 'a'.repeat(300), severity: 'major', evidence: 'e' },
      7,
    ],
  })}\n\`\`\``)
  assert.equal(out.findings.length, 1)
  assert.equal(out.findings[0].title.length, 200)
  assert.equal(out.findings[0].severity, 'major')
})

test('a gate REJECT must point at a check that would fail', () => {
  const gate = input => judgmentFromGate({ type: 'verdict', input, stage: 1, actorId: 'v1' })
  const reject = findings => gate({ decision: 'REJECT', reason: '还不行', findings })
  assert.equal(reject([{ title: '命名可以更好', severity: 'minor' }]), null)
  assert.equal(reject([{ title: '缺日志', severity: 'major' }]), null)
  const checked = reject([
    { title: '缺日志', severity: 'major', check: 'npm test 会因为没有日志失败' },
    { title: '命名可以更好', severity: 'blocker' },
  ])
  assert.equal(checked.decision, 'reject')
  assert.deepEqual(checked.findings, [
    { title: '缺日志', severity: 'major', evidence: '', check: 'npm test 会因为没有日志失败' },
    { title: '命名可以更好', severity: 'minor', evidence: '' },
  ])
})

test('a gate REJECT can land on a judgment or a coverage gap, not only a checked finding', () => {
  const gate = input => judgmentFromGate({ type: 'verdict', input, stage: 1, actorId: 'v1' })
  const base = { decision: 'REJECT', reason: '还不行', coverage: [{ item: 'x', evidence: 'y' }], outsideDiff: '无' }
  const onJudgment = gate({
    ...base,
    judgments: [{ clauseId: 'c2', decision: 'fail', evidence: '读起来像模板' }],
  })
  assert.equal(onJudgment.decision, 'reject')
  assert.deepEqual(onJudgment.judgments, [{ clauseId: 'c2', decision: 'fail', evidence: '读起来像模板' }])
  const onGap = gate({ ...base, coverageGaps: [{ clauseId: 'c2', why: '没有检查盯语气' }] })
  assert.equal(onGap.decision, 'reject')
  assert.deepEqual(onGap.coverageGaps, [{ clauseId: 'c2', why: '没有检查盯语气' }])
  // 只说“我看不对”，没有落到任何结构化地方：不是有效判定。
  assert.equal(gate(base), null)
})

test('a gate REJECT can land on a contract conflict, which is not a delivery fact', () => {
  const gate = input => judgmentFromGate({ type: 'verdict', input, stage: 1, actorId: 'v1' })
  const base = { decision: 'REJECT', reason: '契约两条例子的期望互斥', coverage: [], outsideDiff: '无' }
  const onConflict = gate({
    ...base,
    contractConflicts: [{ clauseIds: ['C1', 'c2'], why: '一条要求删掉连字符，另一条要求保留' }],
  })
  assert.equal(onConflict.decision, 'reject')
  assert.deepEqual(onConflict.contractConflicts, [
    { clauseIds: ['c1', 'c2'], why: '一条要求删掉连字符，另一条要求保留' },
  ])
  // 只有一条契约 id 或没写 why：不是一次能落库的矛盾，退回无效。
  assert.equal(gate({ ...base, contractConflicts: [{ clauseIds: ['c1'], why: '说不清' }] }), null)
  assert.equal(gate({ ...base, contractConflicts: [{ clauseIds: ['c1', 'c2'] }] }), null)
  // 矛盾必须判不通过：判通过时这条信息没有落点。
  assert.equal(gate({
    ...base,
    decision: 'PASS',
    contractConflicts: [{ clauseIds: ['c1', 'c2'], why: '互斥' }],
  }), null)
})

test('a text verdict keeps contract conflicts from its JSON block', () => {
  const out = verdict('不通过：契约两条例子的期望互斥。\n```json\n{"reason":"契约互斥","contractConflicts":[{"clauseIds":["C1","c2"],"why":"互相排斥"}]}\n```')
  assert.deepEqual(out.contractConflicts, [{ clauseIds: ['c1', 'c2'], why: '互相排斥' }])
})

test('a PASS cannot carry a coverage gap', () => {
  const out = judgmentFromGate({
    type: 'verdict',
    input: {
      decision: 'PASS',
      reason: '看起来可以',
      outsideDiff: '无',
      coverage: [{ item: 'x', evidence: 'y' }],
      coverageGaps: [{ clauseId: 'c2', why: '没有检查盯语气' }],
    },
    stage: 1,
    actorId: 'v1',
  })
  assert.equal(out, null)
})

test('a planner gate decision keeps structured human options', () => {
  const judgment = judgmentFromGate({
    type: 'planner',
    input: {
      decision: 'human',
      reason: '两条路都能收，你定',
      options: [
        { id: 'accept', title: '接受当前版本', detail: '写清未证实项', action: 'accept' },
        { id: 'retry', title: '补齐材料', detail: '再查一次', action: 'rework' },
        { id: 'bad', title: '不该出现', action: 'other' },
      ],
    },
    stage: 1,
    actorId: 'lead',
  })
  assert.deepEqual(judgment.options.map(option => [option.id, option.action]), [
    ['accept', 'accept'],
    ['retry', 'rework'],
  ])
  assert.equal(judgment.options[0].text, '接受当前版本：写清未证实项')
  assert.deepEqual(validateJudgment(judgment).options, judgment.options)
})

test('planner decisions keep the note and require an action for human', () => {
  const rework = normalizeJudgment({
    type: 'planner',
    text: '返工\n```json\n{"reason":"把 shared.txt 改成 done"}\n```',
    stage: 1,
    actorId: 'lead',
  })
  assert.equal(rework.decision, 'rework')
  assert.equal(rework.reason, '把 shared.txt 改成 done')
  assert.equal(rework.actionRequired, '')

  const human = normalizeJudgment({
    type: 'planner',
    text: '交给人\n这一步两种收口都行，你定',
    stage: 1,
  })
  assert.equal(human.decision, 'human')
  assert.equal(human.actionRequired, '这一步两种收口都行，你定')
})

test('validation rejects unknown versions and decisions', () => {
  const good = verdict('PASS\n```json\n{"reason":"ok"}\n```')
  assert.ok(validateJudgment(good))
  assert.equal(validateJudgment({ ...good, version: 2 }), null)
  assert.equal(validateJudgment({ ...good, decision: 'maybe' }), null)
  assert.equal(validateJudgment({ ...good, type: 'other' }), null)
})

test('a verdict without a contract is not invented', () => {
  const legacy = { kind: 'verdict', authorId: 'v1', text: 'PASS 可以', ts: 9, meta: { pass: true, reason: '可以', stage: 0, evidenceId: 'e0' } }
  assert.equal(verdictPassed(legacy), true)
  assert.equal(judgmentOf(legacy), null)
  assert.equal(judgmentOf({ kind: 'chat' }), null)
})

test('the gate view maps a verdict reject to fail and routes it', () => {
  const reject = gateResultOf(verdict('REJECT\n缺 beta'))
  assert.equal(reject.decision, 'fail')
  assert.equal(reject.rejectTo, 'planner')
  const pass = gateResultOf(verdict('PASS\n可以'))
  assert.equal(pass.decision, 'pass')
  assert.equal(pass.rejectTo, null)
  const rework = gateResultOf(normalizeJudgment({ type: 'planner', text: '返工\n再试一次', stage: 0 }))
  assert.equal(rework.decision, 'rework')
  assert.equal(rework.rejectTo, 'worker')
  const human = gateResultOf(normalizeJudgment({ type: 'planner', text: '交给人\n你定', stage: 0 }))
  assert.equal(human.decision, 'human')
  assert.equal(human.rejectTo, 'human')
})

test('only an explicit first-line anchor counts as a submitted judgment', () => {
  assert.equal(judgmentAnchorOf('verdict', 'PASS\nok'), 'pass')
  assert.equal(judgmentAnchorOf('verdict', '**REJECT**\nmissing'), 'reject')
  assert.equal(judgmentAnchorOf('verdict', '我看了一下改动，似乎没问题'), null)
  assert.equal(judgmentAnchorOf('verdict', ''), null)
  assert.equal(judgmentAnchorOf('planner', '返工\n重写'), 'rework')
  assert.equal(judgmentAnchorOf('planner', '交给人\n请你定'), 'human')
  assert.equal(judgmentAnchorOf('planner', '@you 验收员判了没过，需要你拍板'), null)
})

test('the missing source survives validation', () => {
  const missing = validateJudgment({
    version: 1,
    type: 'planner',
    decision: 'human',
    reason: '规划师没有提交决定',
    rejectTo: 'human',
    source: 'missing',
  })
  assert.equal(missing.source, 'missing')
})

test('a room planner decision reads its stored contract', () => {
  const judgment = normalizeJudgment({ type: 'planner', text: '返工\n再试一次', stage: 0 })
  assert.equal(plannerDecisionOf({ lastPlannerDecision: { judgment } }).decision, 'rework')
  assert.equal(plannerDecisionOf({}), null)
})

test('verdict clause ids are normalized the way the contract writes them', () => {
  // 验收员写 `C1`、`[c1]`、`c-1` 也要认成契约里的同一条；否则“逐条判断”永远判缺。
  const gate = input => judgmentFromGate({ type: 'verdict', input, stage: 1, actorId: 'v1' })
  const judgment = gate({
    decision: 'PASS',
    reason: '都核过了',
    outsideDiff: '无',
    coverage: [{ clauseId: '[C1]', item: '空格变 -', evidence: '跑了 npm test' }],
    judgments: [
      { clauseId: 'C1', decision: 'pass', evidence: '例子通过' },
      { clauseId: '[C-2]', decision: 'pass', evidence: '例子通过' },
    ],
    coverageGaps: [],
  })
  assert.deepEqual(judgment.judgments.map(item => item.clauseId), ['c1', 'c-2'])
})

test('a judgment written in Chinese is understood, not silently dropped', () => {
  const gate = input => judgmentFromGate({ type: 'verdict', input, stage: 1, actorId: 'v1' })
  const judgment = gate({
    decision: 'PASS',
    reason: '都核过了',
    outsideDiff: '无',
    coverage: [{ item: '空格变 -', evidence: '跑了 npm test' }],
    judgments: [{ clauseId: 'c1', decision: '通过', evidence: '例子通过' }],
    coverageGaps: [],
  })
  assert.deepEqual(judgment.judgments, [{ clauseId: 'c1', decision: 'pass', evidence: '例子通过' }])
})

test('a reject must land on a row that will survive normalisation', () => {
  const gate = input => verdictInputError({ decision: 'REJECT', reason: '不行', ...input })
  // 空行会被归一化丢掉：工具收下它、业务就只剩一条没有落点的退回。
  assert.match(gate({ judgments: [{ decision: 'fail' }] }) ?? '', /落到一处会失败/)
  assert.match(gate({ coverageGaps: [{ clauseId: 'c1' }] }) ?? '', /落到一处会失败/)
  // 写全了的照样收。
  assert.equal(gate({ judgments: [{ decision: 'fail', clauseId: 'c1', evidence: '读起来像模板' }] }), null)
  assert.equal(gate({ coverageGaps: [{ clauseId: 'c1', why: '没有检查盯语气' }] }), null)
})

test('the decision spellings are the same ones the tool prints', () => {
  assert.equal(verdictDecisionOf('接受'), 'PASS')
  assert.equal(verdictDecisionOf('通过'), 'PASS')
  assert.equal(verdictDecisionOf('失败'), 'REJECT')
  assert.equal(verdictDecisionOf('随便'), null)
})

test('note is accepted as the reason, like the tool’s schema says', () => {
  assert.equal(verdictInputError({
    decision: 'PASS',
    note: '看过一遍',
    outsideDiff: '无',
    coverage: [{ item: 'a', evidence: 'b' }],
  }), null)
})

test('a note-only verdict is built by the business too, not just accepted by the tool', () => {
  const judgment = judgmentFromGate({
    type: 'verdict',
    input: { decision: 'PASS', note: '看过一遍', outsideDiff: '无', coverage: [{ item: 'a', evidence: 'b' }] },
  })
  assert.equal(judgment?.reason, '看过一遍')
})

test('an over-long counterexample is never cut into another command', () => {
  // 截断后的命令不是验收员写的那条；平台不跑半条，交回时说清“超过上限、没有跑”。
  const long = `node -e '${'x'.repeat(600)}'`
  const cut = verdict(`通过。\n\`\`\`json\n${JSON.stringify({ falsify: [{ command: long }] })}\n\`\`\``)
  assert.deepEqual(cut.falsify, [{ tooLong: true }])
  const short = 'node tools/check.mjs'
  const whole = verdict(`通过。\n\`\`\`json\n${JSON.stringify({ falsify: [{ command: short }] })}\n\`\`\``)
  assert.deepEqual(whole.falsify, [{ command: short }])
})
