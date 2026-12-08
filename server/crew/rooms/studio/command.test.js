import assert from 'node:assert/strict'
import test from 'node:test'
import { COMMAND_SOURCE, dispatchCommandOf, studioCommandOf } from './command.js'

test('a dispatch command carries stage, source, actor and beat in one shape', () => {
  const command = dispatchCommandOf({
    stageIndex: 2,
    rework: true,
    note: '改这一处',
    source: COMMAND_SOURCE.VERIFIER,
    only: ['executor', 'executor', ''],
    beat: { message: 'm-1' },
  })
  assert.equal(command.action, 'dispatch')
  assert.equal(command.stageIndex, 2)
  assert.equal(command.rework, true)
  assert.equal(command.note, '改这一处')
  assert.equal(command.source, 'verifier')
  // 没写 actor 时，来源就是执行者；不会出现“谁说的”与“谁做的”两张皮。
  assert.equal(command.actor, 'verifier')
  assert.deepEqual(command.only, ['executor'])
  assert.deepEqual(command.beat, { message: 'm-1' })
})

test('a missing stage is refused at construction time', () => {
  assert.throws(() => dispatchCommandOf({ stageIndex: -1 }), /阶段/)
  assert.throws(() => dispatchCommandOf({}), /阶段/)
})

test('an unknown source falls back to the person, never to the verifier', () => {
  const command = studioCommandOf({ action: 'dispatch', stageIndex: 0, source: 'someone-else' })
  assert.equal(command.source, 'you')
  assert.equal(command.actor, 'you')
})
