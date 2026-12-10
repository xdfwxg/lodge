import assert from 'node:assert/strict'
import test from 'node:test'
import { engineOptionsLine } from './prompts.js'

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
