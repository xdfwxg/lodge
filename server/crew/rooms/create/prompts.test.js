import assert from 'node:assert/strict'
import test from 'node:test'
import { alignmentPrompt, engineOptionsLine } from './prompts.js'

test('the planner sees which engines can read images', () => {
  const line = engineOptionsLine([
    { id: 'pi', capabilities: { images: false, imagesChecked: true } },
    { id: 'codex', capabilities: { images: true, imagesChecked: true } },
    // 没查过的引擎不冒充“看不了”：只写名字。
    { id: 'claude', capabilities: {} },
  ])
  assert.match(line, /pi（看不了图）/)
  assert.match(line, /codex（能看图）/)
  assert.doesNotMatch(line, /claude（/)
  assert.match(line, /目标里有图时，选标了“能看图”的引擎/)
})

test('the planner is told to default to one package and one executor', () => {
  const prompt = alignmentPrompt({
    goal: '把发布检查做出来',
    planning: { engines: [{ id: 'claude', available: true }] },
  })
  assert.match(prompt, /crew\.executors 写执行官/)
  assert.match(prompt, /包上 executor 填 id/)
  assert.match(prompt, /默认一步一包一位执行官/)
})
