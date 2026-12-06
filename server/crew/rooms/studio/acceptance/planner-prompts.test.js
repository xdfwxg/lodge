import assert from 'node:assert/strict'
import test from 'node:test'
import { amendAcceptancePrompt } from './amend-prompt.js'
import { exampleMismatchPrompt } from './example-prompt.js'

const room = {
  plan: { contract: { outcomes: [{ id: 'c1', statement: '保留 CJK 扩展区' }] } },
  stages: [
    { title: '对齐', kind: 'decision', state: 'passed' },
    { title: '实现', kind: 'deliverable', state: 'active' },
  ],
}

test('a contract-gap prompt carries the contract and the plan', () => {
  const prompt = amendAcceptancePrompt({
    stageIndex: 1,
    stageTitle: '实现',
    gaps: [{ clauseId: 'c1', why: '没有检查盯着扩展区' }],
    room,
  })
  assert.match(prompt, /当前契约：/)
  assert.match(prompt, /\[c1\] 保留 CJK 扩展区/)
  assert.match(prompt, /当前计划：/)
  assert.match(prompt, /对齐（已过）/)
  assert.match(prompt, /第 1 步「实现」/)
  assert.match(prompt, /例子必须能从要求原话直接推出/)
  assert.match(prompt, /删除和替换成 - 结果相同/)
})

test('an example-mismatch prompt carries the contract and the plan', () => {
  const prompt = exampleMismatchPrompt({
    stageIndex: 1,
    stageTitle: '实现',
    examples: [{ id: 'c1', expect: '㐀', actual: '' }],
    reason: '例子没对上',
    room,
  })
  assert.match(prompt, /当前契约：/)
  assert.match(prompt, /\[c1\] 保留 CJK 扩展区/)
  assert.match(prompt, /当前计划：/)
})
