import assert from 'node:assert/strict'
import test from 'node:test'
import {
  approvedContractOf,
  canonicalContractOf,
  contractHashOf,
  contractImpactOf,
  contractRevisionOf,
  diffContracts,
  nextContractRevision,
} from './contract-revision.js'

const contract = () => ({
  outcomes: [
    { id: 'c1', statement: 'slugify 保留 CJK', observable: '㐀 → 㐀', acceptance: { kind: 'evidence', examples: [{ input: '㐀', expect: '㐀' }] } },
    { id: 'c2', statement: '.env 不出现在改动里', observable: 'git status 没有 .env', acceptance: { kind: 'judgment', why: '要看起点' } },
  ],
  boundaries: ['只改 src/slug.js'],
  nonGoals: ['不改依赖'],
  assumptions: ['仓库已安装依赖'],
})

test('the same contract hashes the same regardless of key order and whitespace', () => {
  const left = contract()
  const right = {
    assumptions: ['仓库已安装依赖'],
    nonGoals: ['不改依赖'],
    boundaries: ['只改 src/slug.js'],
    outcomes: [
      { acceptance: { examples: [{ expect: '㐀', input: '㐀' }], kind: 'evidence' }, observable: '㐀 → 㐀', statement: 'slugify 保留 CJK', id: 'c1' },
      { acceptance: { why: '要看起点', kind: 'judgment' }, observable: 'git status 没有 .env', statement: '.env 不出现在改动里', id: 'c2' },
    ],
  }
  assert.equal(canonicalContractOf(left), canonicalContractOf(right))
  assert.equal(contractHashOf(left), contractHashOf(right))
  assert.match(contractHashOf(left), /^sha256:[0-9a-f]{64}$/)
})

test('a changed clause produces a new hash and a revision record', () => {
  const first = nextContractRevision({ contract: contract(), actor: 'planner', reason: '初次' })
  assert.equal(first.revision, 1)
  assert.equal(first.parentHash, '')
  assert.equal(contractRevisionOf(first), 1)
  const amended = contract()
  amended.outcomes[0].statement = 'slugify 保留 CJK 扩展区'
  const second = nextContractRevision({ contract: amended, previous: first, actor: 'planner', reason: '补扩展区' })
  assert.equal(second.revision, 2)
  assert.equal(second.parentHash, first.hash)
  assert.notEqual(second.hash, first.hash)
  assert.deepEqual(second.changes, [{ op: 'change', clauseId: 'c1', fields: ['statement'] }])
})

test('an amendment given the old contract object still records the change', () => {
  // 改验收方式时传入的是旧合同本身（带 revision），不是版本记录：也要能算出 changes，
  // 否则影响面为空，阶段版本不前进，旧判定会被继续沿用。
  const before = { ...contract(), revision: 1 }
  const after = contract()
  after.outcomes[0].acceptance = { kind: 'evidence', examples: [{ input: 'a b', expect: 'a-b' }] }
  const next = nextContractRevision({ contract: after, previous: before, actor: 'planner' })
  assert.equal(next.revision, 2)
  assert.deepEqual(next.changes, [{ op: 'change', clauseId: 'c1', fields: ['acceptance'] }])
})

test('diff reports added, removed, changed clauses and contract limits', () => {
  const before = contract()
  const after = contract()
  after.outcomes[0].observable = '㐀、𠀀 → 原样'
  after.outcomes.push({ id: 'c3', statement: '删除标点', observable: 'Hello! → Hello', acceptance: { kind: 'evidence', examples: [{ input: 'Hello!', expect: 'Hello' }] } })
  after.boundaries = ['只改 src/slug.js', '不改测试工具']
  const changes = diffContracts(before, after)
  assert.ok(changes.some(item => item.op === 'change' && item.clauseId === 'c1' && item.fields.includes('observable')))
  assert.ok(changes.some(item => item.op === 'add' && item.clauseId === 'c3'))
  assert.ok(changes.some(item => item.op === 'set' && item.field === 'boundaries'))
})

test('a change reports the clauses, stages, open obligations and invalidated checks it touches', () => {
  const before = contract()
  const after = contract()
  after.outcomes[0].statement = 'slugify 保留 CJK 扩展区'
  after.outcomes[1].acceptance = { kind: 'evidence', examples: [{ input: 'git status', expect: 'clean' }] }
  const impact = contractImpactOf({
    before,
    after,
    changes: diffContracts(before, after),
    stages: [
      { title: '对齐', spine: true, clauseIds: [] },
      { title: '实现', clauseIds: ['c1', 'c2'] },
      { title: '收尾', spine: true },
    ],
    obligations: [
      { id: 'o1', state: 'open', stage: 1 },
      { id: 'o2', state: 'completed', stage: 1 },
    ],
  })
  assert.deepEqual(impact.clauses.sort(), ['c1', 'c2'])
  assert.deepEqual(impact.stages, [1])
  assert.deepEqual(impact.obligations, ['o1'])
  // c2 从人判断改成检查证明，旧命令作废；c1 只是改了文字，不作废。
  assert.deepEqual(impact.invalidatedChecks, ['c2'])
})

test('a malformed contract has no identity', () => {
  assert.equal(canonicalContractOf({ outcomes: [] }), null)
  assert.equal(contractHashOf(null), '')
  assert.equal(nextContractRevision({ contract: {} }), null)
})

test('approval records the actor on the same revision', () => {
  const revision = nextContractRevision({ contract: contract(), actor: 'planner' })
  const approved = approvedContractOf({ revision, actor: 'you', at: 123 })
  assert.equal(approved.revision, revision.revision)
  assert.equal(approved.hash, revision.hash)
  assert.equal(approved.approvedBy, 'you')
  assert.equal(approved.approvedAt, 123)
})
