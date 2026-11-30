import assert from 'node:assert/strict'
import test from 'node:test'
import { planVerifierCrew, verifierSlotsOf } from './verifier-crew.js'

const instance = (id, engine, model) => ({
  id,
  engine,
  name: id,
  available: true,
  models: { default: model, options: [model] },
  capabilities: { tools: true, contracts: true },
})

const stages = files => [{ packages: [{ files }] }]
const executors = [{ engine: 'claude', model: 'x' }]

test('a pinned verifier model is used as given, and wins over the fast default', () => {
  const instances = [
    { ...instance('claude', 'claude', ''), models: { default: '', options: [], source: 'cli', fast: 'fast-model' } },
    instance('pi', 'pi', 'exec/model'),
  ]
  const exec = [{ engine: 'pi', model: 'exec/model' }]
  const low = planVerifierCrew({
    stages: [{ packages: [{ files: ['src/a.js'] }] }],
    executors: exec,
    instances,
    prefer: { engine: 'claude', model: 'pinned-model' },
  })
  // 点名的模型必须真的用上：以前只认引擎，模型被换回引擎默认。
  assert.equal(low.verifiers[0].engine, 'claude')
  assert.equal(low.verifiers[0].model, 'pinned-model')
  assert.equal(low.verifiers[0].fast, undefined)
})

test('the review basis says whether this agent body was ever probed', () => {
  const instances = [instance('pi', 'pi', 'exec/model'), instance('codex', 'codex', 'code')]
  const pool = {
    version: 1,
    updatedAt: 1,
    thresholds: {},
    models: {
      'codex:code': { status: 'eligible', defectSamples: 10, cleanSamples: 5, falsePassRate: 0, falseRejectRate: 0 },
    },
  }
  const plan = planVerifierCrew({
    stages: [{ packages: [{ files: ['src/a.js'] }] }],
    executors: [{ engine: 'pi', model: 'exec/model' }],
    instances,
    pool,
  })
  assert.equal(plan.verifiers[0].engine, 'codex')
  assert.equal(plan.verifiers[0].basis, 'eligible')
  // 没有探针记录的身体照常能复核，但依据如实写出来，判定据此标成参考。
  const unprobed = planVerifierCrew({
    stages: [{ packages: [{ files: ['src/a.js'] }] }],
    executors: [{ engine: 'pi', model: 'exec/model' }],
    instances: [instance('codex', 'codex', 'code')],
    pool: null,
  })
  assert.equal(unprobed.verifiers[0].basis, 'untested')
})

test('a low-risk room verifies with the engine fast model, a strong one does not', () => {
  const instances = [
    { ...instance('claude', 'claude', ''), models: { default: '', options: [], source: 'cli', fast: 'fast-model' } },
    instance('pi', 'pi', 'exec/model'),
  ]
  const exec = [{ engine: 'pi', model: 'exec/model' }]
  const low = planVerifierCrew({
    stages: [{ packages: [{ files: ['src/a.js'] }] }],
    contract: { outcomes: [{ id: 'c1', acceptance: { kind: 'evidence', examples: [{ input: 'ls', expect: 'a' }] } }] },
    executors: exec,
    instances,
  })
  // 低风险：一位验收员，用引擎自己声明的小快模型。
  assert.equal(low.slots, 1)
  assert.equal(low.verifiers[0].model, 'fast-model')
  assert.equal(low.verifiers[0].fast, true)
  // 有只能人判的要求：人数不变，但用强模型。
  const judgment = planVerifierCrew({
    stages: [{ packages: [{ files: ['src/a.js'] }] }],
    contract: { outcomes: [{ id: 'c1', acceptance: { kind: 'judgment', why: '看效果' } }] },
    executors: exec,
    instances,
  })
  assert.equal(judgment.slots, 1)
  assert.equal(judgment.verifiers[0].model, '')
  assert.equal(judgment.verifiers[0].fast, undefined)
  // 高风险（并行包）：两位，强模型。
  const parallel = planVerifierCrew({
    stages: [{ packages: [{ files: ['src/a.js'] }, { files: ['src/b.js'] }] }],
    executors: exec,
    instances,
  })
  assert.equal(parallel.slots, 2)
  assert.equal(parallel.verifiers.every(item => item.fast !== true), true)
})

test('a normal step needs one verifier; parallel or protected files need two', () => {
  assert.equal(verifierSlotsOf(stages(['src/a.js'])), 1)
  assert.equal(verifierSlotsOf([{ packages: [{ files: ['src/a.js'] }, { files: ['src/b.js'] }] }]), 2)
  assert.equal(verifierSlotsOf(stages(['package.json'])), 2)
  assert.equal(verifierSlotsOf(stages(['.env'])), 2)
})

test('the platform picks a verifier from a different vendor than the executor', () => {
  const crew = planVerifierCrew({
    stages: stages(['src/a.js']),
    executors,
    instances: [instance('claude', 'claude', 'x'), instance('pi', 'pi', 'y')],
  })
  assert.equal(crew.slots, 1)
  assert.deepEqual(crew.verifiers.map(item => item.engine), ['pi'])
  assert.equal(crew.selfReview, false)
})

test('a high-risk step gets two verifiers from different vendors', () => {
  const crew = planVerifierCrew({
    stages: stages(['package.json', 'package-lock.json']),
    executors,
    instances: [instance('claude', 'claude', 'x'), instance('pi', 'pi', 'y'), instance('kimi', 'kimi', 'z')],
  })
  assert.equal(crew.slots, 2)
  assert.deepEqual(new Set(crew.verifiers.map(item => item.engine)), new Set(['pi', 'kimi']))
})

test('one vendor only: the verifier is the same vendor and is labelled self-review', () => {
  const crew = planVerifierCrew({
    stages: stages(['package.json']),
    executors,
    instances: [instance('claude', 'claude', 'x')],
  })
  assert.equal(crew.verifiers.length, 1)
  assert.equal(crew.selfReview, true)
})

test('a model excluded by the probe pool is not picked', () => {
  const crew = planVerifierCrew({
    stages: stages(['src/a.js']),
    executors,
    instances: [instance('claude', 'claude', 'x'), instance('pi', 'pi', 'y')],
    pool: { version: 1, models: { 'pi:y': { status: 'excluded' } } },
  })
  assert.deepEqual(crew.verifiers.map(item => item.engine), ['claude'])
  assert.equal(crew.selfReview, true)
})

test('no usable engine means no verifier', () => {
  const crew = planVerifierCrew({ stages: stages(['src/a.js']), executors, instances: [] })
  assert.match(crew.error, /没有可用的验收员/)
})

test('a pinned verifier is used first when it is ready', () => {
  const crew = planVerifierCrew({
    stages: stages(['src/a.js']),
    executors,
    instances: [instance('codex', 'codex', 'z'), instance('pi', 'pi', 'y'), instance('claude', 'claude', 'x')],
    prefer: { engine: 'claude' },
  })
  assert.deepEqual(crew.verifiers.map(item => item.engine), ['claude'])
})

test('a pin for an engine that is not ready falls back to the platform rule', () => {
  const absent = { ...instance('kimi', 'kimi', 'z'), available: false }
  const crew = planVerifierCrew({
    stages: stages(['src/a.js']),
    executors,
    instances: [absent, instance('pi', 'pi', 'y')],
    prefer: { engine: 'kimi' },
  })
  assert.deepEqual(crew.verifiers.map(item => item.engine), ['pi'])
})

test('a pinned model matches any model the instance offers, not just its default', () => {
  const claude = { ...instance('claude', 'claude', 'claude-sonnet-5'), models: { default: '', options: [{ id: 'claude-sonnet-5' }], source: 'cli' } }
  const crew = planVerifierCrew({
    stages: stages(['src/a.js']),
    executors,
    instances: [instance('codex', 'codex', 'z'), claude],
    prefer: { engine: 'claude', model: 'claude-sonnet-5' },
  })
  assert.deepEqual(crew.verifiers.map(item => item.engine), ['claude'])
})

test('a pinned model the instance does not offer falls back instead of pretending', () => {
  const crew = planVerifierCrew({
    stages: stages(['src/a.js']),
    executors,
    instances: [instance('codex', 'codex', 'z'), instance('claude', 'claude', 'x')],
    prefer: { engine: 'claude', model: 'not-installed' },
  })
  assert.deepEqual(crew.verifiers.map(item => item.engine), ['codex'])
})
