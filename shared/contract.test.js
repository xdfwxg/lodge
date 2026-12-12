import assert from 'node:assert/strict'
import test from 'node:test'
import { CONTRACT_EXAMPLE_RULE, ambiguousExampleOf, contractAmbiguousExampleOf, contractCoversProblemOf, contractVisualProblemOf, evidenceExamplesOf, invalidatesChecks, normalizeContract, visualClauseIdsOf } from './contract.js'

test('an example that cannot tell “remove” from “replace with -” is refused', () => {
  // 标点和空格挨在一起：删掉标点、空格变 -，和整段都变 -，结果一样。
  assert.deepEqual(
    ambiguousExampleOf({ input: 'Hello,  World!!', expect: 'hello-world' }),
    { input: 'Hello,  World!!', expect: 'hello-world' },
  )
  // 标点不紧挨空格：删除和替换会得到不同结果，是合格例子。
  assert.equal(ambiguousExampleOf({ input: 'A_B!', expect: 'ab' }), null)
  assert.equal(ambiguousExampleOf({ input: 'A_B!', expect: 'a-b' }), null)
  assert.equal(ambiguousExampleOf({ input: '你好，世界', expect: '你好世界' }), null)
  // 不是分隔符变换的例子不在这里猜。
  assert.equal(ambiguousExampleOf({ input: '打开页面', expect: '看到按钮' }), null)
  assert.equal(ambiguousExampleOf({ input: '', expect: '' }), null)
  assert.equal(contractAmbiguousExampleOf({
    outcomes: [{ id: 'c6', acceptance: { kind: 'evidence', examples: [{ input: 'Hello,  World!!', expect: 'hello-world' }] } }],
  })?.id, 'c6')
})

test('visual clauses split by contract kind', () => {
  const plan = {
    contract: {
      outcomes: [
        { id: 'eye', acceptance: { kind: 'evidence', visual: true, examples: [{ input: '看图', expect: '完整' }] } },
        { id: 'human', acceptance: { kind: 'judgment', visual: true, why: '人看' } },
        { id: 'text', acceptance: { kind: 'evidence', visual: false, examples: [{ input: '读', expect: '写清' }] } },
      ],
    },
  }
  const stage = { clauseIds: ['eye', 'human', 'text'] }
  assert.deepEqual([...visualClauseIdsOf({ plan, stage, kind: 'evidence' })], ['eye'])
  assert.deepEqual([...visualClauseIdsOf({ plan, stage, kind: 'judgment' })], ['human'])
  assert.deepEqual([...visualClauseIdsOf({ plan, stage })].sort(), ['eye', 'human'])
})

test('a contract keeps observable outcomes and stable ids', () => {
  const contract = normalizeContract({
    outcomes: [
      { id: 'export', statement: '导出按钮能用', observable: '点导出会下载 CSV' },
      { statement: '文案说清楚', observable: 'README 里有三节' },
    ],
    boundaries: ['只改导出'],
    nonGoals: ['不做移动端'],
    assumptions: ['仓库可写'],
  })
  assert.equal(contract.version, 1)
  assert.deepEqual(contract.outcomes.map(item => item.id), ['export', 'o2'])
  assert.equal(contract.outcomes[0].observable, '点导出会下载 CSV')
  assert.deepEqual(contract.boundaries, ['只改导出'])
})

test('dependsOn keeps only other clause ids and drops self', () => {
  const contract = normalizeContract({
    outcomes: [
      { id: 'a', statement: 'a', observable: 'a' },
      { id: 'b', statement: 'b', observable: 'b', dependsOn: ['A', 'b', 'c', ''] },
    ],
    boundaries: ['只改这一处'],
    nonGoals: ['不做别的'],
  })
  assert.deepEqual(contract.outcomes[1].dependsOn, ['a', 'c'])
})

test('target quotes are kept verbatim and checked against the goal', () => {
  const contract = normalizeContract({
    outcomes: [{
      id: 'export',
      statement: '导出按钮能用',
      observable: '点导出会下载 CSV',
      covers: [' 把导出按钮做出来 ', '', '别的先不动'],
    }],
  })
  assert.deepEqual(contract.outcomes[0].covers, ['把导出按钮做出来', '别的先不动'])
  assert.equal(contractCoversProblemOf(contract, '给应用把导出按钮做出来，别的先不动'), '')
  assert.match(contractCoversProblemOf(contract, '把登录按钮做出来'), /在目标里找不到/)
  const noCovers = normalizeContract({ outcomes: [{ id: 'c1', statement: '能跑', observable: '退出码 0' }] })
  assert.match(contractCoversProblemOf(noCovers, '让测试能跑'), /没有引用目标原文/)
})

test('the example rule separates deleting from replacing', () => {
  assert.match(CONTRACT_EXAMPLE_RULE, /删掉\/去掉/)
  assert.match(CONTRACT_EXAMPLE_RULE, /不能用别的字符顶替/)
  assert.match(CONTRACT_EXAMPLE_RULE, /删除和替换成 - 结果相同/)
})

test('an acceptance declares whether the result itself is visual', () => {
  const contract = normalizeContract({
    outcomes: [
      { id: 'image', statement: '鸟图完整', observable: '看图', acceptance: { kind: 'evidence', visual: true, examples: [{ input: '看图', expect: '完整' }] } },
      { id: 'text', statement: '说明写清', observable: '读说明', acceptance: { kind: 'judgment', why: '人读', visual: false } },
    ],
  })
  assert.equal(contract.outcomes[0].acceptance.visual, true)
  assert.equal(contract.outcomes[1].acceptance.visual, false)
})

test('visual declarations are all-or-none across a contract', () => {
  const partial = normalizeContract({
    outcomes: [
      { id: 'a', statement: '图', observable: '图完整', acceptance: { kind: 'evidence', visual: true, examples: [{ input: '看图', expect: '完整' }] } },
      { id: 'b', statement: '文', observable: '文字', acceptance: { kind: 'judgment', why: '人读' } },
    ],
  })
  assert.match(contractVisualProblemOf(partial), /每条 acceptance/)
  const complete = normalizeContract({
    outcomes: [
      { id: 'a', statement: '图', observable: '图完整', acceptance: { kind: 'evidence', visual: true, examples: [{ input: '看图', expect: '完整' }] } },
      { id: 'b', statement: '文', observable: '文字', acceptance: { kind: 'judgment', visual: false, why: '人读' } },
    ],
  })
  assert.equal(contractVisualProblemOf(complete), '')
  const old = normalizeContract({
    outcomes: [
      { id: 'a', statement: '图', observable: '图完整', acceptance: { kind: 'evidence', examples: [{ input: '看图', expect: '完整' }] } },
    ],
  })
  assert.equal(contractVisualProblemOf(old), '')
})

test('a long example command survives intact', () => {
  // 真房：370 字的例子被归一化截到 200，平台拿半条命令去跑，判出一个假的“没做到”。
  const input = `node -e "const p=require('./lodge-proof.json');console.log([p.entry,...p.steps.map(s=>s.run||s)].join('\\n'))" | while read -r c; do sh -c "$c" >/dev/null 2>&1 || { echo step-fail; exit 1; }; done; echo all-steps-ok; echo done`
  assert.ok(input.length > 200 && input.length < 500, `length ${input.length}`)
  assert.deepEqual(evidenceExamplesOf({ examples: [{ input, expect: 'all-steps-ok' }] }), [{ input, expect: 'all-steps-ok' }])
})

test('an outcome without a statement or observable signal is dropped', () => {
  assert.equal(normalizeContract({ outcomes: [{ statement: '能跑' }] }), null)
  assert.equal(normalizeContract({ outcomes: [] }), null)
  assert.equal(normalizeContract(null), null)
})

test('duplicate ids are made unique instead of overwriting', () => {
  const contract = normalizeContract({
    outcomes: [
      { id: 'same', statement: 'A', observable: 'a' },
      { id: 'same', statement: 'B', observable: 'b' },
    ],
  })
  assert.deepEqual(contract.outcomes.map(item => item.id), ['same', 'same-2'])
})

test('an empty contract is not a contract', () => {
  assert.equal(normalizeContract({ boundaries: ['x'] }), null)
})

test('an outcome carries the way it will be checked', () => {
  const contract = normalizeContract({
    outcomes: [
      { id: 'run', statement: '能跑', observable: '退出码 0', acceptance: { kind: 'evidence' } },
      { id: 'tone', statement: '语气自然', observable: '读起来像人', acceptance: { kind: 'judgment', why: '机器判不了语气' } },
    ],
  })
  // 命令由知道代码的执行官交回时给，规划师只定“怎么算做到”。
  assert.deepEqual(contract.outcomes[0].acceptance, { kind: 'evidence' })
  assert.deepEqual(contract.outcomes[1].acceptance, { kind: 'judgment', why: '机器判不了语气' })
})

test('a judgment with no reason, or an unknown kind, is dropped and the outcome stays', () => {
  const contract = normalizeContract({
    outcomes: [
      { id: 'a', statement: 'A', observable: 'a', acceptance: { kind: 'check', command: 'npm test' } },
      { id: 'b', statement: 'B', observable: 'b', acceptance: { kind: 'judgment' } },
      { id: 'c', statement: 'C', observable: 'c', acceptance: { kind: 'other', why: 'x' } },
    ],
  })
  assert.deepEqual(contract.outcomes.map(item => item.id), ['a', 'b', 'c'])
  assert.equal('acceptance' in contract.outcomes[0], false)
  assert.equal('acceptance' in contract.outcomes[1], false)
  assert.equal('acceptance' in contract.outcomes[2], false)
})

test('changing a contract example does not invalidate the executor check', () => {
  // 只有“从人判断改成要检查证明”才作废旧命令：例子由平台自己跑，命令管的是绑定这次改动。
  const example = value => ({ kind: 'evidence', example: value })
  assert.equal(invalidatesChecks({ kind: 'judgment', why: 'x' }, example({ input: 'a', expect: 'b' })), true)
  assert.equal(invalidatesChecks(undefined, example({ input: 'a', expect: 'b' })), true)
  assert.equal(invalidatesChecks(example({ input: 'a', expect: 'b' }), example({ input: 'c', expect: 'd' })), false)
  assert.equal(invalidatesChecks(example({ input: 'a', expect: 'b' }), { kind: 'judgment', why: 'x' }), false)
})

test('an evidence outcome carries a set of examples, and the single shorthand still normalizes', () => {
  const one = normalizeContract({
    outcomes: [{ statement: 'A', observable: 'a', acceptance: { kind: 'evidence', example: { input: 'x', expect: 'y' } } }],
  })
  assert.deepEqual(one.outcomes[0].acceptance.examples, [{ input: 'x', expect: 'y' }])
  const many = normalizeContract({
    outcomes: [{
      statement: 'A',
      observable: 'a',
      acceptance: { kind: 'evidence', examples: Array.from({ length: 6 }, (_, index) => ({ input: `i${index}`, expect: `o${index}` })) },
    }],
  })
  assert.equal(many.outcomes[0].acceptance.examples.length, 4)
  const empty = normalizeContract({
    outcomes: [{ statement: 'A', observable: 'a', acceptance: { kind: 'evidence', examples: [{ input: '', expect: 'y' }] } }],
  })
  assert.deepEqual(empty.outcomes[0].acceptance, { kind: 'evidence' })
})
