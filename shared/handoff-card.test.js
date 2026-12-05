import assert from 'node:assert/strict'
import test from 'node:test'
import { handoffSentenceOf } from './handoff-card.js'

test('a dispatch card keeps only the human sentence', () => {
  assert.equal(
    handoffSentenceOf('@执行官 第 1 步「写 hello.txt」交给你。', ['执行官']),
    '交给你。',
  )
})

test('a review card keeps only the ask', () => {
  assert.equal(
    handoffSentenceOf('@验收员 第 2 步「写检查器」结果好了，请复核。', ['验收员']),
    '结果好了，请复核。',
  )
})

test('targets in the middle and step references are removed once', () => {
  assert.equal(
    handoffSentenceOf('第 1 步「实现」验收通过；@规划师 接着安排下一步。', ['规划师']),
    '验收通过；接着安排下一步。',
  )
  assert.equal(
    handoffSentenceOf('验收退回了第 1 步；@规划师 接手决定重做还是交给人。', ['规划师']),
    '验收退回了；接手决定重做还是交给人。',
  )
  assert.equal(
    handoffSentenceOf('@执行官 验收退回，按上面的意见重做第 1 步。', ['执行官']),
    '验收退回，按上面的意见重做。',
  )
})

test('a target with a space is removed as one name', () => {
  assert.equal(
    handoffSentenceOf('@Claude Code 第 3 步「发布」交给你。', ['Claude Code', '验收员']),
    '交给你。',
  )
})

test('a sentence with no structured prefix is left intact', () => {
  assert.equal(handoffSentenceOf('全部验收员通过；收尾。', ['规划师']), '全部验收员通过；收尾。')
})
