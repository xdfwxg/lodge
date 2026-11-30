import assert from 'node:assert/strict'
import test from 'node:test'
import { evidenceExamplesOf, invalidatesChecks, normalizeContract, proseExpectOf } from './contract.js'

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

test('a long example command survives intact', () => {
  // 真房：370 字的例子被归一化截到 200，平台拿半条命令去跑，判出一个假的“没做到”。
  const input = `node -e "const p=require('./lodge-proof.json');console.log([p.entry,...p.steps.map(s=>s.run||s)].join('\\n'))" | while read -r c; do sh -c "$c" >/dev/null 2>&1 || { echo step-fail; exit 1; }; done; echo all-steps-ok; echo done`
  assert.ok(input.length > 200 && input.length < 500, `length ${input.length}`)
  assert.deepEqual(evidenceExamplesOf({ examples: [{ input, expect: 'all-steps-ok' }] }), [{ input, expect: 'all-steps-ok' }])
})

test('an expectation written as “contains …” is treated as prose, not output', () => {
  // 真房：规划师把“包含”当平台语法写进 expect，例子永远对不上，来回改两趟就停了。
  assert.notEqual(proseExpectOf('contains "hello lodge"\nexit=0'), '')
  assert.notEqual(proseExpectOf('  Contains hello'), '')
  // 不是描述的行照旧放行：expect 就是命令原样打印的字。
  assert.equal(proseExpectOf('hello lodge\nexit=0'), '')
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
