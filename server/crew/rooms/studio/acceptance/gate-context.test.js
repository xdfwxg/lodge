import assert from 'node:assert/strict'
import test from 'node:test'
import { gateContextOf } from './gate-context.js'

const room = {
  stages: [{ title: '实现', state: 'active', clauseIds: ['c1', 'c2'] }],
  plan: {
    contract: {
      outcomes: [
        {
          id: 'c1',
          statement: '打印 ok',
          acceptance: { kind: 'evidence', examples: [{ input: 'printf "ok\\n"', expect: 'ok' }] },
        },
        {
          id: 'c2',
          statement: '人能判断',
          acceptance: { kind: 'judgment', why: '看截图' },
        },
      ],
    },
  },
}

test('executors get the contract examples they must match when they hand back', () => {
  const context = gateContextOf({ room, stageIndex: 0 })
  assert.equal(context.stage, 0)
  assert.deepEqual(context.requirements.find(item => item.id === 'c1').examples, [{ input: 'printf "ok\\n"', expect: 'ok' }])
  // 只能人判的要求没有例子；执行官不需要“要不要验收员亲手看”的标记。
  assert.equal(context.requirements.find(item => item.id === 'c2').examples, undefined)
  assert.equal('needsYou' in context.requirements[0], false)
})

test('the verifier context also says which requirements only the platform can judge', () => {
  const acceptance = [{ id: 'c1', status: 'passed', vacuous: false, mutation: 'killed' }]
  const context = gateContextOf({ room, stageIndex: 0, acceptance })
  assert.equal(context.requirements.find(item => item.id === 'c1').needsYou, false)
  // 没有结果的条目不能当成“平台判得了”：缺结果就是没人证明。
  assert.equal(context.requirements.find(item => item.id === 'c2').needsYou, true)
})
