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

test('a pinned verifier model is used as given', () => {
  const instances = [
    { ...instance('claude', 'claude', ''), models: { default: '', options: [], source: 'cli' } },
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
