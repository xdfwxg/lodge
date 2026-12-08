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

test('a pinned verifier names an engine; the engine decides its model', () => {
  const instances = [
    { ...instance('claude', 'claude', ''), models: { default: '', options: [], source: 'cli' } },
    instance('pi', 'pi', 'exec/model'),
  ]
  const exec = [{ engine: 'pi', model: 'exec/model' }]
  const low = planVerifierCrew({
    stages: [{ packages: [{ files: ['src/a.js'] }] }],
    executors: exec,
    instances,
    prefer: { engine: 'claude' },
  })
  assert.equal(low.verifiers[0].engine, 'claude')
  // 验收员不带模型：模型取那台引擎自己的默认值。
  assert.equal(low.verifiers[0].model, undefined)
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

test('an engine that needs its own control plane cannot verify', () => {
  // 验收员只连模型；启动要连自家服务的引擎在这里开不了，哪怕它别的能力都齐。
  const crew = planVerifierCrew({
    stages: stages(['src/a.js']),
    executors: [{ engine: 'pi' }],
    instances: [
      instance('pi', 'pi', 'y'),
      {
        ...instance('codex', 'codex', 'z'),
        capabilities: { tools: true, contracts: true, controlHosts: ['chatgpt.com'], controlHostsDeclared: true },
      },
    ],
  })
  assert.deepEqual(crew.verifiers.map(item => item.engine), ['pi'])
})

test('an engine with an undeclared control plane cannot verify either', () => {
  const crew = planVerifierCrew({
    stages: stages(['src/a.js']),
    executors: [{ engine: 'pi' }],
    instances: [
      instance('pi', 'pi', 'y'),
      {
        ...instance('unknown', 'unknown', 'z'),
        capabilities: { tools: true, contracts: true, controlHostsDeclared: false },
      },
    ],
  })
  assert.deepEqual(crew.verifiers.map(item => item.engine), ['pi'])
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

test('a model written in the pin does not change who verifies', () => {
  // 模型不是点名的一部分：旧房间里可能还留着 model 字段，它不该让点名失效或换人。
  const crew = planVerifierCrew({
    stages: stages(['src/a.js']),
    executors,
    instances: [instance('codex', 'codex', 'z'), instance('claude', 'claude', 'x')],
    prefer: { engine: 'claude', model: 'not-installed' },
  })
  assert.deepEqual(crew.verifiers.map(item => item.engine), ['claude'])
})

test('between equally independent verifiers, the one that can see images goes first', () => {
  const crew = planVerifierCrew({
    stages: stages(['src/a.js']),
    executors,
    instances: [
      instance('pi', 'pi', 'y'),
      { ...instance('kimi', 'kimi', 'z'), capabilities: { tools: true, contracts: true, images: true } },
    ],
  })
  assert.deepEqual(crew.verifiers.map(item => item.engine), ['kimi'])
  // 普通交付里独立性仍然优先：同厂商的视觉引擎不能挤掉独立的普通引擎。
  const other = planVerifierCrew({
    stages: stages(['src/a.js']),
    executors,
    instances: [
      { ...instance('claude', 'claude', 'x'), capabilities: { tools: true, contracts: true, images: true } },
      instance('pi', 'pi', 'y'),
    ],
  })
  assert.deepEqual(other.verifiers.map(item => item.engine), ['pi'])
})

test('a visual step with no image-capable verifier stops instead of picking a blind one', () => {
  const crew = planVerifierCrew({
    stages: stages(['assets/bird-fixed.svg']),
    executors,
    instances: [{
      ...instance('pi', 'pi', 'y'),
      capabilities: { tools: true, contracts: true, images: false, imagesChecked: true },
    }],
    requiresVision: true,
  })
  assert.equal(crew.visionState, 'unavailable')
  assert.match(crew.error, /没有能看图的验收员/)
})

test('an unchecked vision capability says it is unchecked, not missing', () => {
  const crew = planVerifierCrew({
    stages: stages(['assets/bird-fixed.svg']),
    executors,
    instances: [instance('pi', 'pi', 'y')],
    requiresVision: true,
  })
  assert.equal(crew.visionState, 'unknown')
  assert.match(crew.error, /还没确认/)
})

test('a pinned blind verifier does not take the place of one that can see', () => {
  const crew = planVerifierCrew({
    stages: stages(['assets/bird-fixed.svg']),
    executors,
    instances: [
      instance('pi', 'pi', 'y'),
      { ...instance('claude', 'claude', 'x'), capabilities: { tools: true, contracts: true, images: true } },
    ],
    prefer: { engine: 'pi' },
    requiresVision: true,
  })
  assert.deepEqual(crew.verifiers.map(item => item.engine), ['claude'])
})

test('a visual high-risk step keeps a blind verifier for non-visual clauses', () => {
  const crew = planVerifierCrew({
    stages: [{ packages: [{ files: ['assets/bird.svg'] }, { files: ['src/a.js'] }] }],
    executors,
    instances: [
      instance('pi', 'pi', 'y'),
      { ...instance('claude', 'claude', 'x'), capabilities: { tools: true, contracts: true, images: true } },
    ],
    requiresVision: true,
  })
  assert.equal(crew.slots, 2)
  // 至少一位能看；盲的那位留下只判文字和检查，视觉条款在复核时不会进它的覆盖表。
  assert.deepEqual(crew.verifiers.map(item => item.engine), ['claude', 'pi'])
})

test('a visual delivery gets eyes before independence', () => {
  const crew = planVerifierCrew({
    stages: stages(['assets/bird-fixed.svg']),
    executors,
    instances: [
      instance('pi', 'pi', 'y'),
      { ...instance('claude', 'claude', 'x'), capabilities: { tools: true, contracts: true, images: true } },
    ],
    requiresVision: true,
  })
  // 看图是这个任务的前提；同厂商的视觉验收员也比看不见的独立验收员有用。
  assert.deepEqual(crew.verifiers.map(item => item.engine), ['claude'])
  assert.equal(crew.selfReview, true)
})
