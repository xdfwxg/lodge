import assert from 'node:assert/strict'
import test from 'node:test'
import { decidePlan, preparePlan } from './plan-decision.js'

const proposal = overrides => ({
  contract: { outcomes: [] },
  plan: {
    inputs: [],
    stages: [{
      title: '实现',
      deliverable: 'ship',
      packages: [{ title: '实现', files: ['src/app.js'], clauseIds: [] }],
    }],
  },
  crew: { executors: [{ engine: 'claude-code', name: '执行' }] },
  ...overrides,
})

const room = overrides => ({
  id: 'room-1',
  goal: '改 src/app.js',
  stages: [{ title: '对齐', kind: 'decision', state: 'active' }],
  ...overrides,
})

const instance = (id, overrides = {}) => ({
  id,
  engine: id,
  name: id,
  available: true,
  models: { default: `${id}-model`, options: [`${id}-model`] },
  capabilities: { approvalReview: true, tools: true, contracts: true },
  ...overrides,
})

test('preparePlan canonicalizes a CLI name and lists engines that need registration', () => {
  const prepared = preparePlan({
    proposal: proposal(),
    instances: [instance('claude'), instance('pi', { state: 'unsupported' })],
  })
  assert.equal(prepared.proposal.crew.executors[0].engine, 'claude')
  const pending = preparePlan({
    proposal: proposal({ crew: { executors: [{ engine: 'pi' }] } }),
    instances: [instance('pi', { state: 'unsupported' })],
  })
  assert.deepEqual(pending.pending, ['pi'])
})

test('decidePlan refuses a goal file that belongs to no package or input', () => {
  const decision = decidePlan({
    room: room(),
    proposal: proposal({ plan: { inputs: [], stages: [{ title: '实现', packages: [] }] } }),
    instances: [instance('claude')],
    boundary: { checked: true, gaps: [] },
    workspaceCapabilities: { merge: true },
  })
  assert.equal(decision.ok, false)
  assert.match(decision.text, /既不在工作包里/)
})

test('decidePlan refuses missing inputs and a non-mergeable multi-executor plan', () => {
  const missing = decidePlan({
    room: room(),
    proposal: proposal({ plan: { inputs: ['assets/a.png'], stages: [{ title: '实现', packages: [{ files: ['src/app.js'] }] }] } }),
    instances: [instance('claude')],
    boundary: { checked: true, gaps: [] },
    missingInputs: ['assets/a.png'],
    workspaceCapabilities: { merge: true },
  })
  assert.match(missing.text, /找不到/)

  const parallel = decidePlan({
    room: room({ goal: '改 src/app.js' }),
    proposal: proposal({ crew: { executors: [{ engine: 'claude' }, { engine: 'pi' }] } }),
    instances: [instance('claude'), instance('pi')],
    boundary: { checked: true, gaps: [] },
    workspaceCapabilities: { merge: false },
  })
  assert.match(parallel.text, /普通目录/)
})

test('a machine visual plan builds with any available verifier', () => {
  const decision = decidePlan({
    room: room({ goal: '把鸟图修好' }),
    proposal: proposal({
      crew: { executors: [{ engine: 'claude' }] },
      contract: {
        outcomes: [{
          id: 'out',
          statement: '鸟图修好了',
          acceptance: { kind: 'evidence', visual: true, examples: [{ input: '看 assets/bird.png', expect: '鸟是完整的' }] },
        }],
      },
      plan: {
        inputs: [],
        stages: [{
          title: '实现',
          deliverable: 'ship',
          clauseIds: ['out'],
          packages: [{ title: '实现', files: ['assets/bird.png'], clauseIds: ['out'] }],
        }],
      },
    }),
    instances: [instance('claude')],
    boundary: { checked: true, gaps: [] },
    workspaceCapabilities: { merge: true },
  })
  // 验收员只判文字、检查和客观事实；机器能判的视觉效果由平台检查，不需要验收员有眼睛。
  assert.equal(decision.ok, true)
  assert.equal(decision.verifiers.length, 1)
})

test('a human-judged visual plan does not require a vision verifier', () => {
  const decision = decidePlan({
    room: room({ goal: '把鸟图修好' }),
    proposal: proposal({
      crew: { executors: [{ engine: 'claude' }] },
      contract: {
        outcomes: [{
          id: 'out',
          statement: '鸟图修好了',
          acceptance: { kind: 'judgment', visual: true, why: '由人看效果' },
        }],
      },
      plan: {
        inputs: [],
        stages: [{
          title: '实现',
          deliverable: 'ship',
          clauseIds: ['out'],
          packages: [{ title: '实现', files: ['assets/bird.png'], clauseIds: ['out'] }],
        }],
      },
    }),
    instances: [instance('claude')],
    boundary: { checked: true, gaps: [] },
    workspaceCapabilities: { merge: true },
  })
  assert.equal(decision.ok, true)
  assert.equal(decision.verifiers.length, 1)
})

test('a visual input with no sighted executor stops as a machine gap', () => {
  const decision = decidePlan({
    room: room({ goal: '把鸟图修好' }),
    proposal: proposal({
      crew: { executors: [{ engine: 'claude' }] },
      contract: {
        outcomes: [{
          id: 'out',
          statement: '说明写好了',
          acceptance: { kind: 'judgment', why: '由人看' },
        }],
      },
      plan: {
        inputs: ['assets/bird.png'],
        visualInputs: ['assets/bird.png'],
        stages: [{
          title: '实现',
          deliverable: 'ship',
          clauseIds: ['out'],
          packages: [{ title: '实现', files: ['src/app.js'], clauseIds: ['out'] }],
        }],
      },
    }),
    instances: [instance('claude')],
    boundary: { checked: true, gaps: [] },
    workspaceCapabilities: { merge: true },
  })
  assert.equal(decision.action, 'stop-worker-vision')
  assert.equal(decision.visionState, 'unknown')
})

test('a visual input with a sighted alternative asks the planner to switch executor', () => {
  const decision = decidePlan({
    room: room({ goal: '把鸟图修好' }),
    proposal: proposal({
      crew: { executors: [{ engine: 'pi' }] },
      contract: {
        outcomes: [{
          id: 'out',
          statement: '说明写好了',
          acceptance: { kind: 'judgment', why: '由人看' },
        }],
      },
      plan: {
        inputs: ['assets/bird.png'],
        visualInputs: ['assets/bird.png'],
        stages: [{
          title: '实现',
          deliverable: 'ship',
          clauseIds: ['out'],
          packages: [{ title: '实现', files: ['src/app.js'], clauseIds: ['out'] }],
        }],
      },
    }),
    instances: [
      instance('pi'),
      { ...instance('claude'), capabilities: { approvalReview: true, tools: true, contracts: true, images: true, imagesChecked: true } },
    ],
    boundary: { checked: true, gaps: [] },
    workspaceCapabilities: { merge: true },
  })
  assert.equal(decision.ok, false)
  assert.equal(decision.fix, 'planner')
  assert.match(decision.text, /换一个能看图的执行官/)
})

test('decidePlan turns unchecked or impossible sandbox facts into stop actions', () => {
  assert.equal(decidePlan({
    room: room(),
    proposal: proposal(),
    instances: [instance('claude')],
    boundary: { checked: false, gaps: [] },
  }).action, 'stop-unchecked')
  assert.equal(decidePlan({
    room: room(),
    proposal: proposal(),
    instances: [instance('claude')],
    boundary: { checked: true, gaps: [{ id: 'net', label: '出网', hard: true, state: 'unsupported' }] },
  }).action, 'stop-gaps')
  // Windows 还没有能力基准：没有报告也照常开工，不当成没检查过拦下来。
  assert.notEqual(decidePlan({
    room: room(),
    proposal: proposal(),
    instances: [instance('claude')],
    boundary: { checked: false, gaps: [], backend: 'windows', profile: 'standard' },
  }).action, 'stop-unchecked')
})
