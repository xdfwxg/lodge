import assert from 'node:assert/strict'
import test from 'node:test'
import { resumeBodyOf } from './resume.js'

test('resuming an acted member resends the complete task package', () => {
  const body = resumeBodyOf({
    prompt: '阶段 2「实现」。合同：第 3 版。工作包：src/a.js；只改这些文件。',
  })
  assert.match(body, /继续刚才没做完的部分/)
  assert.match(body, /完整的任务包/)
  assert.match(body, /合同：第 3 版/)
  assert.match(body, /src\/a\.js/)
})

test('a resume without a stored package still says what to do', () => {
  const body = resumeBodyOf({ prompt: '' })
  assert.match(body, /继续刚才没做完的部分/)
  assert.doesNotMatch(body, /完整的任务包/)
})
