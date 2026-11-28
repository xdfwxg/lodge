import assert from 'node:assert/strict'
import test from 'node:test'
import { CONFLICT_REPAIR_LIMIT, conflictRepairPrompt } from './conflict-repair.js'

test('the repair prompt says where to see both sides and how to hand back', () => {
  const prompt = conflictRepairPrompt({
    room: { primaryBranch: 'crew/abc/integration', goal: 'ship it' },
    stage: { title: 'impl' },
    stageIndex: 1,
    conflict: { files: ['shared.txt', 'tools/check.mjs'] },
  })
  assert.match(prompt, /第 2 步「impl」/)
  assert.match(prompt, /shared\.txt、tools\/check\.mjs/)
  assert.match(prompt, /git merge --no-edit crew\/abc\/integration/)
  assert.match(prompt, /git add -A && git commit/)
  assert.match(prompt, /不要改与冲突无关的文件/)
})

test('a repair prompt without a branch still tells the executor what to do', () => {
  const prompt = conflictRepairPrompt({ room: {}, stage: {}, stageIndex: 0, conflict: { files: [] } })
  assert.doesNotMatch(prompt, /git merge/)
  assert.match(prompt, /没有列出文件名/)
})

test('repairs stop before they become an endless loop', () => {
  assert.equal(CONFLICT_REPAIR_LIMIT, 2)
})
