import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
      boundaries: ['不改接口'],
      nonGoals: ['不加批量导出'],
      assumptions: ['浏览器支持下载'],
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
  // 边界和假设跟着契约留在同一个先读文件里，prompt 不再抄一遍。
  assert.deepEqual(context.contract, {
    boundaries: ['不改接口'],
    nonGoals: ['不加批量导出'],
    assumptions: ['浏览器支持下载'],
  })
})

test('gate context strips invisible text from the contract given to the engine', () => {
  const dirty = {
    ...room,
    plan: {
      contract: {
        ...room.plan.contract,
        outcomes: [
          { ...room.plan.contract.outcomes[0], statement: '打印​ok' },
          room.plan.contract.outcomes[1],
        ],
        boundaries: ['只改​接口'],
      },
    },
  }
  const context = gateContextOf({ room: dirty, stageIndex: 0 })
  assert.equal(context.requirements[0].statement, '打印ok')
  assert.deepEqual(context.contract.boundaries, ['只改接口'])
  // 房间里的契约原文不动，只清洗写给引擎的副本。
  assert.equal(dirty.plan.contract.boundaries[0], '只改​接口')
})

test('executors get the proof submission shape in the file they are told to read first', () => {
  // 真房：执行官被要求写 lodge-proof.json，但 gate-context 里只有要求和认领，
  // 它只能去翻产品源码猜格式，十几次工具调用都花在这上面。
  const context = gateContextOf({
    room,
    stageIndex: 0,
    claim: { files: ['a.txt'], dispatchId: 'a-1', outcomes: ['c1'] },
  })
  assert.equal(context.proof.kind, 'command')
  assert.equal(context.proof.entry, '一条能重跑的命令')
  assert.deepEqual(context.proof.steps, [{ run: '另一条能重跑的命令', outcomes: ['c1'] }])
  assert.match(context.proof.note, /只能读交付仓库里的文件/)
  // 工作包要求跟着认领一起进上下文；acceptanceKind 让 submit_work 当场检查认领和证明。
  assert.deepEqual(context.claim.outcomes, ['c1'])
  assert.equal(context.requirements.find(item => item.id === 'c1').acceptanceKind, 'evidence')
  assert.equal(context.requirements.find(item => item.id === 'c2').acceptanceKind, 'judgment')
})

test('the written gate context carries the proof contract into the work copy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-gate-proof-'))
  try {
    assert.equal(writeGateContext({
      path: dir,
      room,
      stageIndex: 0,
      claim: { files: ['a.txt'], dispatchId: 'a-1' },
    }), true)
    const written = JSON.parse(readFileSync(join(dir, '.crew', 'gate-context.json'), 'utf8'))
    assert.equal(written.proof.kind, 'command')
    assert.equal(written.proof.entry, '一条能重跑的命令')
    assert.deepEqual(written.contract, {
      boundaries: ['不改接口'],
      nonGoals: ['不加批量导出'],
      assumptions: ['浏览器支持下载'],
    })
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
    requirements: [{
      id: 'custom',
      statement: '自定义要求',
      acceptance: { kind: 'evidence', examples: [{ input: '跑', expect: '过' }] },
    }],
    evidence: { proof: { kind: 'command', entry: '自定义命令', steps: [], note: '' } },
  }
  const context = gateContextOf({
    room,
    stageIndex: 0,
    claim: { files: ['a.txt'], dispatchId: 'a-1' },
    task,
  })
  assert.equal(context.requirements[0].id, 'custom')
  assert.equal(context.requirements[0].statement, '自定义要求')
  assert.equal(context.proof.entry, '自定义命令')
})

test('the verifier context also says which requirements only the platform can judge', () => {
  const acceptance = [{ id: 'c1', status: 'passed', vacuous: false, mutation: 'killed' }]
  const context = gateContextOf({ room, stageIndex: 0, acceptance, review: true })
  assert.equal(context.requirements.find(item => item.id === 'c1').needsYou, false)
  // 没有结果的条目不能当成“平台判得了”：缺结果就是没人证明。
  assert.equal(context.requirements.find(item => item.id === 'c2').needsYou, true)
  // 契约边界已经在验收员 prompt 里，复核上下文不再重复一份。
  assert.equal('contract' in context, false)
})

test('a human visual requirement is not asked of the verifier', () => {
  const visualRoom = {
    ...room,
    plan: {
      contract: {
        outcomes: [{
          id: 'look',
          statement: '风格合适',
          acceptance: { kind: 'judgment', visual: true, why: '好不好看由人判断' },
        }],
      },
    },
    stages: [{ title: '实现', state: 'active', clauseIds: ['look'] }],
  }
  const context = gateContextOf({ room: visualRoom, stageIndex: 0, acceptance: [], review: true })
  // 没有平台结果时普通 judgment 会要验收员覆盖；人判视觉例外，门禁不能把它算成 needsYou。
  assert.equal(context.requirements[0].needsYou, false)
})

test('the room render capability is in the gate context', () => {
  const context = gateContextOf({
    room: { ...room, render: { svg: true, html: true, raster: true } },
    stageIndex: 0,
  })
  assert.deepEqual(context.environment.capabilities.render, {
    svg: 'available',
    html: 'available',
    raster: 'available',
  })
})

test('the gate context never writes through a symlinked .crew or file', () => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-gate-context-link-'))
  const outside = mkdtempSync(join(tmpdir(), 'lodge-gate-context-outside-'))
  try {
    const secret = join(outside, 'secret.json')
    writeFileSync(secret, 'ORIGINAL')
    mkdirSync(join(root, '.crew'), { recursive: true })
    symlinkSync(secret, join(root, '.crew', 'gate-context.json'))
    assert.equal(writeGateContext({ path: root, room, stageIndex: 0 }), true)
    // 链接被换成普通文件，工作区外那份没被改写。
    assert.equal(readFileSync(secret, 'utf8'), 'ORIGINAL')
    assert.equal(lstatSync(join(root, '.crew', 'gate-context.json')).isSymbolicLink(), false)
    assert.match(readFileSync(join(root, '.crew', 'gate-context.json'), 'utf8'), /"stage":0/)

    // .crew 本身被换成指到工作区外的软链：拒绝写入。
    const root2 = mkdtempSync(join(tmpdir(), 'lodge-gate-context-dir-'))
    symlinkSync(outside, join(root2, '.crew'))
    assert.equal(writeGateContext({ path: root2, room, stageIndex: 0 }), false)
    assert.equal(existsSync(join(outside, 'gate-context.json')), false)
    rmSync(root2, { recursive: true, force: true })
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})
