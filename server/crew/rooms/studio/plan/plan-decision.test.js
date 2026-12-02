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
})
