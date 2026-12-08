import assert from 'node:assert/strict'
import test from 'node:test'
import { coverageClausesOf, coverageGapsOf, coverageNeedsOf, coverageRequirementsOf } from './coverage.js'

const room = (done, stages) => ({ plan: { done }, stages })

const outcomes = [
  { id: 'export', statement: '导出能用', observable: '点导出会下载 CSV' },
  { id: 'docs', statement: '有一页说明', observable: 'README 能照着做' },
]
const contractRoom = stages => ({ plan: { contract: { outcomes } }, stages })

test('a contract stage covers the outcomes named by its clause ids', () => {
  const current = contractRoom([{ clauseIds: ['export'] }, { clauseIds: ['docs'] }])
  assert.deepEqual(coverageClausesOf({ room: current, stageIndex: 0 }), [outcomes[0]])
  assert.deepEqual(coverageClausesOf({ room: current, stageIndex: 1 }), [outcomes[1]])
})

test('a contract stage without clause ids falls back to every outcome', () => {
  assert.deepEqual(coverageClausesOf({ room: contractRoom([{}]), stageIndex: 0 }), outcomes)
})

test('a clause the platform already passed and bound does not have to be restated', () => {
  const current = contractRoom([{ clauseIds: ['export', 'docs'] }])
  // 平台在交付副本里把 export 跑绿了，且改动前会红：这条不再要验收员复述。
  const acceptance = [
    { id: 'export', status: 'passed', vacuous: false, mutation: 'killed' },
    { id: 'docs', status: 'missing' },
  ]
  assert.deepEqual(
    coverageNeedsOf({ room: current, stageIndex: 0, acceptance }).map(item => item.id),
    ['docs'],
  )
  // 没跑过、跑红、改动前也绿、契约给了例子：都还要验收员亲手给证据。
  for (const result of [
    { id: 'export', status: 'failed' },
    { id: 'export', status: 'passed', vacuous: true, mutation: 'survived' },
    { id: 'export', status: 'passed', vacuous: false, examples: [{ input: 'a', expect: 'b' }] },
  ]) {
    assert.deepEqual(
      coverageNeedsOf({ room: current, stageIndex: 0, acceptance: [result] }).map(item => item.id),
      ['export', 'docs'],
    )
  }
  // 还没有平台结果时，整阶段的条款都要覆盖。
  assert.deepEqual(
    coverageNeedsOf({ room: current, stageIndex: 0, acceptance: [] }).map(item => item.id),
    ['export', 'docs'],
  )
})

test('a blind verifier is not asked to cover visual clauses', () => {
  const visualOutcomes = [
    {
      id: 'image',
      statement: '鸟图完整',
      observable: '看图',
      acceptance: { kind: 'evidence', visual: true, examples: [{ input: '看图', expect: '完整' }] },
    },
    {
      id: 'text',
      statement: '说明写清',
      observable: '读说明',
      acceptance: { kind: 'evidence', visual: false, examples: [{ input: '读', expect: '写清' }] },
    },
  ]
  const current = {
    plan: { contract: { outcomes: visualOutcomes } },
    stages: [{
      clauseIds: ['image', 'text'],
      packages: [{ clauseIds: ['image', 'text'], files: ['assets/bird.png', 'src/a.js'] }],
    }],
  }
  const all = coverageNeedsOf({ room: current, stageIndex: 0, acceptance: [] }).map(item => item.id)
  assert.deepEqual(all, ['image', 'text'])
  const blind = coverageNeedsOf({ room: current, stageIndex: 0, acceptance: [], canSeeImages: false })
  assert.deepEqual(blind.map(item => item.id), ['text'])
  const sighted = coverageNeedsOf({ room: current, stageIndex: 0, acceptance: [], canSeeImages: true })
  assert.deepEqual(sighted.map(item => item.id), ['image', 'text'])
})

test('contract coverage takes the clause id, or the requirement text when the id is missing', () => {
  const requirements = coverageClausesOf({ room: contractRoom([{ clauseIds: ['export'] }]), stageIndex: 0 })
  assert.deepEqual(coverageGapsOf({
    requirements,
    coverage: [{ clauseId: 'export', item: '导出能用', evidence: '点了导出，下载到 CSV' }],
  }), [])
  // 没写 clauseId 但写的是这条要求本身：算覆盖，不逼模型抄 id。
  assert.deepEqual(coverageGapsOf({
    requirements,
    coverage: [{ item: '导出能用', evidence: '点了导出，下载到 CSV' }],
  }), [])
  // id 自己起了个名字、说的话是这条要求：也算覆盖——判定的是工作，不是标签。
  assert.deepEqual(coverageGapsOf({
    requirements,
    coverage: [{ clauseId: 'myslug', item: '导出能用', evidence: '点了导出，下载到 CSV' }],
  }), [])
  assert.deepEqual(coverageGapsOf({
    requirements,
    coverage: [{ clauseId: 'myslug', item: '另一件事', evidence: '无关' }],
  }).length, requirements.length)
  // 写的是另一件事（哪怕相关）：还是缺口。
  assert.deepEqual(coverageGapsOf({
    requirements,
    coverage: [{ item: '有一页说明', evidence: '读了 README' }],
  }), requirements)
})

test('contract coverage matches the clause id regardless of case', () => {
  const requirements = coverageClausesOf({ room: contractRoom([{ clauseIds: ['export'] }]), stageIndex: 0 })
  assert.deepEqual(coverageGapsOf({
    requirements,
    coverage: [{ clauseId: 'EXPORT', item: '导出能用', evidence: '点了导出，下载到 CSV' }],
  }), [])
})

test('an intermediate stage only needs its own deliverable', () => {
  const current = room(['整轮能跑'], [
    { title: '目标对齐', kind: 'decision', state: 'passed' },
    { title: '实现', kind: 'deliverable', state: 'active', deliverable: '导出按钮能用' },
    { title: '补文档', kind: 'deliverable', state: 'pending', deliverable: '写一页说明' },
    { title: '验收与结论', kind: 'decision', state: 'pending' },
  ])
  assert.deepEqual(coverageRequirementsOf({ room: current, stageIndex: 1 }), ['导出按钮能用'])
})

test('the last work stage also covers every done condition', () => {
  const current = room(['导出能点', '说明能照着操作'], [
    { title: '目标对齐', kind: 'decision', state: 'passed' },
    { title: '实现', kind: 'deliverable', state: 'passed', deliverable: '导出按钮能用' },
    { title: '补文档', kind: 'deliverable', state: 'active', deliverable: '写一页说明' },
    { title: '验收与结论', kind: 'decision', state: 'pending' },
  ])
  assert.deepEqual(coverageRequirementsOf({ room: current, stageIndex: 2 }), [
    '写一页说明',
    '导出能点',
    '说明能照着操作',
  ])
})

test('coverage matches exact text, copied prefixes and punctuation variants', () => {
  const requirements = ['导出按钮能用', '说明能照着操作']
  assert.deepEqual(coverageGapsOf({
    requirements,
    coverage: [
      { item: '交付物：导出按钮能用。', evidence: '读了 src/export.js' },
      { item: '说明能照着操作', evidence: '照着 README 走了一遍' },
    ],
  }), [])
  assert.deepEqual(coverageGapsOf({
    requirements,
    coverage: [{ item: '导出按钮能用', evidence: '读了 src/export.js' }],
  }), ['说明能照着操作'])
})

test('an empty coverage table cannot silently pass a requirement', () => {
  assert.deepEqual(coverageGapsOf({ requirements: ['导出按钮能用'], coverage: [] }), ['导出按钮能用'])
  assert.deepEqual(coverageGapsOf({ requirements: ['导出按钮能用'], coverage: null }), ['导出按钮能用'])
})
