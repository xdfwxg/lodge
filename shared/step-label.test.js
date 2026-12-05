import assert from 'node:assert/strict'
import test from 'node:test'
import { stepHeadingAt, stepLabelAt, stepNumberAt, stepTitleOf } from './step-label.js'

const stages = [
  { title: '目标对齐', kind: 'decision' },
  { title: '第 1 步：新建 hello.txt', kind: 'deliverable' },
  { title: '第 2 步：新建 tools/check.mjs 检查器', kind: 'deliverable' },
  { title: '验收与结论', kind: 'decision' },
]

test('only delivery stages carry a step number', () => {
  assert.equal(stepNumberAt(stages, 0), null)
  assert.equal(stepNumberAt(stages, 1), 1)
  assert.equal(stepNumberAt(stages, 2), 2)
  assert.equal(stepNumberAt(stages, 3), null)
  assert.equal(stepLabelAt(stages, 2), '第 2 步')
})

test('a planner title keeps its name, not its own number', () => {
  assert.equal(stepTitleOf('第 1 步：新建 hello.txt'), '新建 hello.txt')
  assert.equal(stepTitleOf('第2步 新建 hello.txt'), '新建 hello.txt')
  assert.equal(stepTitleOf('第 ３ 步、新建 hello.txt'), '新建 hello.txt')
  assert.equal(stepHeadingAt(stages, 1), '第 1 步「新建 hello.txt」')
  assert.equal(stepHeadingAt(stages, 2), '第 2 步「新建 tools/check.mjs 检查器」')
})

test('a phase keeps its name and has no step number', () => {
  assert.equal(stepHeadingAt(stages, 0), '目标对齐')
  assert.equal(stepHeadingAt(stages, 3), '验收与结论')
})

test('an explicit title is cleaned too, and can be clipped', () => {
  assert.equal(stepHeadingAt(stages, 1, { title: '第 9 步：别的名字' }), '第 1 步「别的名字」')
  assert.equal(stepHeadingAt(stages, 1, { title: '一共十个字的交付物名字', maxTitle: 4 }), '第 1 步「一共十个…」')
})
