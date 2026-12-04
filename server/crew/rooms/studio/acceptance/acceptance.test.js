import assert from 'node:assert/strict'
import test from 'node:test'
import { acceptanceOf, deliveryBlockersOf, deliveryFactsOf, requiresProofOf } from './acceptance.js'

const evidence = (meta = {}) => ({ id: 'e-1', kind: 'evidence', seq: 10, meta: { stage: 0, kind: 'result', ...meta } })
const codes = blockers => blockers.map(item => item.code)

test('a verified proof with no out-of-bounds changes has no delivery blocker', () => {
  const facts = deliveryFactsOf({
    evidence: evidence({
      proof: { status: 'verified', entries: [{ entry: 'node tools/check.mjs', status: 'verified' }] },
      changedFiles: ['hello.txt'],
    }),
  })
  assert.deepEqual(deliveryBlockersOf({ facts, requireProof: true }), [])
  assert.deepEqual(facts.proof.entries, ['node tools/check.mjs'])
  assert.deepEqual(facts.changedFiles, ['hello.txt'])
})

test('every delivery problem is one blocker with a sentence the room can show', () => {
  const outside = deliveryFactsOf({ evidence: evidence({ outOfBounds: { files: ['a.txt'], reverted: [] } }) })
  assert.deepEqual(codes(deliveryBlockersOf({ facts: outside })), ['out-of-bounds'])

  const failed = deliveryFactsOf({ evidence: evidence({ proof: { status: 'failed', error: 'entry 退出 1' } }) })
  assert.match(deliveryBlockersOf({ facts: failed })[0].text, /entry 退出 1/)

  const weak = deliveryFactsOf({ evidence: evidence({ proof: { status: 'verified', weak: true } }) })
  assert.deepEqual(codes(deliveryBlockersOf({ facts: weak })), ['proof-weak'])
  // 平台自己跑过、改动前会红的契约检查已经绑定了这次改动，弱 proof 不单独挡签收。
  assert.deepEqual(codes(deliveryBlockersOf({ facts: weak, acceptanceBound: true })), [])
  // “行为不变”的步骤本来就要在改动前后都绿：弱 proof 不是它的缺陷。
  assert.deepEqual(codes(deliveryBlockersOf({ facts: weak, behavior: 'preserve' })), [])
  // 声明了要改变行为的步骤仍然被挡：让交付自己说清这次改了什么。
  assert.deepEqual(codes(deliveryBlockersOf({ facts: weak, behavior: 'change' })), ['proof-weak'])
})

test('a record with no proof is only a blocker when the step declares requirements', () => {
  const facts = deliveryFactsOf({ evidence: evidence({}) })
  assert.equal(facts.proof.status, 'unknown')
  assert.deepEqual(deliveryBlockersOf({ facts, requireProof: false }), [])
  assert.deepEqual(codes(deliveryBlockersOf({ facts, requireProof: true })), ['proof-missing'])
  // 声明了 clauseIds 或工作包的步骤就要求证明；示例房那种没有声明的步骤不要求。
  // 证明清单不属于工作包，每一步的交付都带自己的证明——没有“以后某一步再交”的例外。
  assert.equal(requiresProofOf({ stage: { title: 'impl', clauseIds: ['c1'] } }), true)
  assert.equal(requiresProofOf({ stage: { packages: [{ files: ['a'] }] } }), true)
  assert.equal(requiresProofOf({ stage: { title: 'impl' } }), false)
})

test('platform checks that went red before the change can carry a weak proof', () => {
  const room = {
    goal: 'ship it',
    stages: [{ title: 'impl', state: 'active', clauseIds: ['c1'] }],
    members: [{ id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier' }],
    verifiers: ['verifier'],
  }
  const weak = evidence({ proof: { status: 'verified', weak: true }, changedFiles: ['hello.txt'] })
  const pass = {
    id: 'v-1',
    kind: 'verdict',
    authorId: 'verifier',
    seq: 11,
    meta: {
      stage: 0,
      pass: true,
      evidenceId: 'e-1',
      judgment: { decision: 'pass', stage: 0, evidenceId: 'e-1' },
      acceptanceChecks: [{ id: 'c1', status: 'passed', exit: 0, vacuous: false }],
    },
  }
  const bound = acceptanceOf({ room, stageIndex: 0, messages: [weak, pass], evidence: weak })
  assert.equal(bound.ok, true)
  // 只有改动前也绿的检查时，它绑不住这次改动，弱 proof 仍然挡住签收。
  const vacuousOnly = {
    ...pass,
    meta: { ...pass.meta, acceptanceChecks: [{ id: 'c1', status: 'passed', exit: 0, vacuous: true }] },
  }
  const unbound = acceptanceOf({ room, stageIndex: 0, messages: [weak, vacuousOnly], evidence: weak })
  assert.deepEqual(codes(unbound.blockers), ['proof-weak'])
  // 执行官写的检查常带新测试：起点上绿、把实现退回后会红，同样算绑住了这次改动。
  const killed = {
    ...pass,
    meta: { ...pass.meta, acceptanceChecks: [{ id: 'c1', status: 'passed', exit: 0, vacuous: true, mutation: 'killed' }] },
  }
  const killedBound = acceptanceOf({ room, stageIndex: 0, messages: [weak, killed], evidence: weak })
  assert.equal(killedBound.ok, true)
})

test('acceptance is one decision: delivery facts plus the verdict', () => {
  const room = {
    goal: 'ship it',
    stages: [{ title: 'impl', state: 'active', clauseIds: ['c1'], deliverable: '把事做完' }],
    members: [{ id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier' }],
    verifiers: ['verifier'],
  }
  const verified = evidence({
    proof: { status: 'verified', entries: [{ entry: 'node --test', status: 'verified' }] },
    changedFiles: ['hello.txt'],
  })
  const pass = {
    id: 'v-1',
    kind: 'verdict',
    authorId: 'verifier',
    seq: 11,
    meta: { stage: 0, pass: true, evidenceId: 'e-1', judgment: { decision: 'pass', stage: 0, evidenceId: 'e-1' } },
  }
  const ok = acceptanceOf({ room, stageIndex: 0, messages: [verified, pass], evidence: verified })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.blockers, [])

  // 证明本身不合格：交付的事实说了算，和谁验收无关。
  const unproven = evidence({ changedFiles: ['hello.txt'] })
  const blocked = acceptanceOf({ room, stageIndex: 0, messages: [unproven, pass], evidence: unproven })
  assert.equal(blocked.ok, false)
  assert.deepEqual(codes(blocked.blockers), ['proof-missing'])

  // 没有结果证据：第一个 blocker 就是这件事。
  const noResult = acceptanceOf({ room, stageIndex: 0, messages: [], evidence: undefined })
  assert.deepEqual(codes(noResult.blockers), ['no-result'])
})

test('a rejection still blocks unless a human explicitly releases the step', () => {
  const room = {
    goal: 'ship it',
    stages: [{ title: 'impl', state: 'active', clauseIds: ['c1'], deliverable: '把事做完' }],
    members: [{ id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier' }],
    verifiers: ['verifier'],
  }
  const verified = evidence({
    proof: { status: 'verified', entries: [{ entry: 'node --test', status: 'verified' }] },
    changedFiles: ['hello.txt'],
  })
  const reject = {
    id: 'v-2',
    kind: 'verdict',
    authorId: 'verifier',
    seq: 12,
    meta: { stage: 0, pass: false, evidenceId: 'e-1', judgment: { decision: 'reject', stage: 0, evidenceId: 'e-1' } },
  }
  const strict = acceptanceOf({ room, stageIndex: 0, messages: [verified, reject], evidence: verified })
  assert.equal(strict.ok, false)
  assert.deepEqual(codes(strict.blockers), ['verdict-rejected'])
  assert.equal(strict.released, false)

  // 人点了“直接判通过”：签收放行，但结果里记着这是放行，不是验收通过。
  const released = acceptanceOf({ room, stageIndex: 0, messages: [verified, reject], evidence: verified, allowHumanRelease: true })
  assert.equal(released.ok, true)
  assert.deepEqual(released.blockers, [])
  assert.equal(released.released, true)

  // 没被退回时，放行不改变什么，也不冒充“人工通过”。
  const pass = { ...reject, id: 'v-3', meta: { stage: 0, pass: true, evidenceId: 'e-1', judgment: { decision: 'pass', stage: 0, evidenceId: 'e-1' } } }
  const plain = acceptanceOf({ room, stageIndex: 0, messages: [verified, pass], evidence: verified, allowHumanRelease: true })
  assert.equal(plain.ok, true)
  assert.equal(plain.released, false)
})

test('an unsupported proof is not missing; it goes to the verifier or human', () => {
  const facts = deliveryFactsOf({ evidence: evidence({ proof: { status: 'unsupported', kind: 'visual' } }) })
  assert.equal(facts.proof.status, 'unsupported')
  assert.deepEqual(deliveryBlockersOf({ facts, requireProof: true }), [])
})

test('an unsupported proof in a room without a verifier needs a human', () => {
  const room = {
    goal: 'ship it',
    stages: [{ title: 'impl', state: 'active', clauseIds: ['c1'], deliverable: '把事做完' }],
    members: [],
    verifiers: [],
  }
  const proof = evidence({ proof: { status: 'unsupported', kind: 'visual' }, changedFiles: ['hello.txt'] })
  const blocked = acceptanceOf({ room, stageIndex: 0, messages: [proof], evidence: proof })
  assert.deepEqual(codes(blocked.blockers), ['proof-unsupported'])
  const released = acceptanceOf({ room, stageIndex: 0, messages: [proof], evidence: proof, allowHumanRelease: true })
  assert.equal(released.blockers.some(item => item.code === 'proof-unsupported'), false)
})

test('mixed supported and unsupported proofs still need a human when there is no verifier', () => {
  const room = {
    goal: 'ship it',
    stages: [{ title: 'impl', state: 'active', clauseIds: ['c1'], deliverable: '把事做完' }],
    members: [],
    verifiers: [],
  }
  const proof = evidence({
    proof: {
      status: 'verified',
      entries: [{ entry: 'node --test', status: 'verified' }],
      unsupported: [{ kind: 'visual', summary: '截图' }],
    },
    changedFiles: ['hello.txt'],
  })
  const blocked = acceptanceOf({ room, stageIndex: 0, messages: [proof], evidence: proof })
  assert.deepEqual(codes(blocked.blockers), ['proof-unsupported'])
})
