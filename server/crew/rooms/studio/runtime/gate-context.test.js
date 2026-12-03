import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { gateContextOf, writeGateContext } from './gate-context.js'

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

test('executors get the proof file and shape in the file they are told to read first', () => {
  // 真房：执行官被要求写 lodge-proof.json，但 gate-context 里只有要求和认领，
  // 它只能去翻产品源码猜格式，十几次工具调用都花在这上面。
  const context = gateContextOf({
    room,
    stageIndex: 0,
    claim: { files: ['a.txt'], dispatchId: 'a-1' },
    proofFile: 'lodge-proof/1.json',
  })
  assert.equal(context.proof.file, 'lodge-proof/1.json')
  assert.equal(context.proof.entry, '一条能重跑的命令')
  assert.deepEqual(context.proof.steps, [{ run: '另一条能重跑的命令', outcomes: ['这条命令证明的契约要求 id'] }])
  assert.match(context.proof.note, /只能读交付仓库里的文件/)
})

test('the written gate context carries the proof contract into the work copy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-gate-proof-'))
  try {
    assert.equal(writeGateContext({
      path: dir,
      room,
      stageIndex: 0,
      claim: { files: ['a.txt'], dispatchId: 'a-1' },
      proofFile: 'lodge-proof.json',
    }), true)
    const written = JSON.parse(readFileSync(join(dir, '.crew', 'gate-context.json'), 'utf8'))
    assert.equal(written.proof.file, 'lodge-proof.json')
    assert.equal(written.proof.entry, '一条能重跑的命令')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a provided task package is the source of requirements and proof', () => {
  const task = {
    acceptance: [{
      id: 'custom',
      statement: '自定义要求',
      acceptance: { kind: 'evidence', examples: [{ input: '跑', expect: '过' }] },
    }],
    evidence: { proof: { file: 'custom-proof.json', entry: '自定义命令', steps: [], note: '' } },
  }
  const context = gateContextOf({
    room,
    stageIndex: 0,
    proofFile: 'custom-proof.json',
    claim: { files: ['a.txt'], dispatchId: 'a-1' },
    task,
  })
  assert.equal(context.requirements[0].id, 'custom')
  assert.equal(context.requirements[0].statement, '自定义要求')
  assert.equal(context.proof.file, 'custom-proof.json')
})

test('the verifier context also says which requirements only the platform can judge', () => {
  const acceptance = [{ id: 'c1', status: 'passed', vacuous: false, mutation: 'killed' }]
  const context = gateContextOf({ room, stageIndex: 0, acceptance })
  assert.equal(context.requirements.find(item => item.id === 'c1').needsYou, false)
  // 没有结果的条目不能当成“平台判得了”：缺结果就是没人证明。
  assert.equal(context.requirements.find(item => item.id === 'c2').needsYou, true)
})
