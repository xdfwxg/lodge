import assert from 'node:assert/strict'
import test from 'node:test'
import { PERSONALITIES, personalityPrompt } from '../../../../shared/personalities.js'
import { chatKind } from './kind.js'

test('five personalities each carry a label and an instruction', () => {
  assert.equal(PERSONALITIES.length, 5)
  for (const item of PERSONALITIES) {
    assert.ok(item.id !== '' && item.label !== '' && item.instruction.length > 20)
    assert.equal(item.turnCue, undefined)
  }
})

test('the prompt states the boundary and the chosen personality', () => {
  const text = personalityPrompt('rigorous')
  assert.match(text, /你的性格：严谨审慎/)
  assert.doesNotMatch(text, /每个角色固定下面其中一种性格/)
  assert.match(personalityPrompt('unknown'), /中立持衡/)
})

test('chat member souls carry the personality instruction and their own judgment', () => {
  const soul = chatKind.memberSoul({ name: '甲', personality: 'gentle' })
  assert.match(soul, /温良善听/)
  assert.match(soul, /多数 15–35 字/)
  assert.match(soul, /不要为了合群改口/)
})
