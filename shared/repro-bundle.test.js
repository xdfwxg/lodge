import assert from 'node:assert/strict'
import test from 'node:test'
import { REPRO_BUNDLE_SCHEMA, reproBundleOf } from './repro-bundle.js'

const grant = (over = {}) => ({
  work: 'read-write',
  read: 'allowlist',
  network: 'proxy',
  backend: 'seatbelt',
  osBuild: '24A335',
  policyHash: 'a'.repeat(64),
  sites: ['github.com', 'registry.npmjs.org'],
  capabilities: { checked: true, schema: 1, version: 3, hash: 'b'.repeat(64), gaps: [] },
  ...over,
})

const delivery = (over = {}) => ({
  roomId: 'room-1',
  name: '导出按钮',
  goal: '做完导出',
  completedAt: 1000,
  commit: 'abcdef123456',
  workspacePath: '/tmp/work',
  stages: [
    {
      index: 1,
      title: '实现',
      results: [
        {
          id: 'e1',
          turnId: 'turn-1',
          grant: grant(),
          outputs: [{ path: 'src/a.js', bytes: 12, sha256: 'c'.repeat(64) }],
          egress: [
            { host: 'github.com', port: 443, verdict: 'allowed', count: 2 },
            { host: 'example.com', port: 80, verdict: 'denied', count: 1 },
          ],
        },
      ],
      verdicts: [{ checks: [{ command: 'npm test' }, { command: 'node tools/check.mjs' }] }],
      proof: { entry: 'npm test' },
    },
  ],
  ...over,
})

test('the bundle copies the boundary and machine facts the platform already reported', () => {
  const bundle = reproBundleOf({ room: { id: 'room-1', name: '导出按钮', goal: '做完导出' }, delivery: delivery() })
  assert.equal(bundle.schema, REPRO_BUNDLE_SCHEMA)
  assert.deepEqual(bundle.room, { id: 'room-1', name: '导出按钮', goal: '做完导出' })
  assert.deepEqual(bundle.round, { completedAt: 1000, commit: 'abcdef123456', workspacePath: '/tmp/work' })
  assert.deepEqual(bundle.machine, {
    osBuild: '24A335',
    backend: 'seatbelt',
    capabilities: { checked: true, schema: 1, version: 3, hash: 'b'.repeat(64), gaps: [] },
  })
  assert.deepEqual(bundle.policies, [{
    stage: 1,
    title: '实现',
    turnId: 'turn-1',
    hash: 'a'.repeat(64),
    backend: 'seatbelt',
    work: 'read-write',
    read: 'allowlist',
    network: 'proxy',
    sites: ['github.com', 'registry.npmjs.org'],
  }])
  // 实际去过的远程主机：和声明的清单并排。
  assert.deepEqual(bundle.egress, [
    { stage: 1, host: 'github.com', port: 443, verdict: 'allowed', count: 2 },
    { stage: 1, host: 'example.com', port: 80, verdict: 'denied', count: 1 },
  ])
  assert.deepEqual(bundle.sources, [])
  assert.deepEqual(bundle.outputs, [{ stage: 1, path: 'src/a.js', bytes: 12, sha256: 'c'.repeat(64) }])
  assert.deepEqual(bundle.outputsSkipped, [])
  assert.equal(bundle.outputsOmitted, 0)
  assert.equal(bundle.outputsComplete, true)
  // 检查命令去重：证明的入口也是验收员核过的命令之一。
  assert.deepEqual(bundle.rerun, { where: '/tmp/work', commands: ['npm test', 'node tools/check.mjs'] })
})

test('receipts own the rerun commands when the delivery has them', () => {
  const bundle = reproBundleOf({
    delivery: delivery({
      receipts: [
        { id: 'cr-1', origin: 'delivered', command: 'node verify.mjs', status: 'passed' },
        { id: 'cr-2', origin: 'probe', command: 'node baseline.mjs', status: 'failed' },
        { id: 'cr-3', origin: 'delivered', command: 'node verify.mjs', status: 'passed' },
      ],
    }),
  })
  assert.deepEqual(bundle.rerun.commands, ['node verify.mjs'])
})

test('the machine facts come from the latest result that has a boundary', () => {
  const stage = delivery().stages[0]
  const bundle = reproBundleOf({
    delivery: delivery({
      stages: [
        { ...stage, results: [{ id: 'e1', turnId: 'turn-1', grant: grant({ osBuild: '24A000', policyHash: 'd'.repeat(64) }) }] },
        { ...stage, index: 2, results: [{ id: 'e2', turnId: 'turn-2', grant: grant({ osBuild: '24A335', policyHash: 'e'.repeat(64), capabilities: { checked: false } }) }] },
      ],
    }),
  })
  assert.equal(bundle.machine.osBuild, '24A335')
  assert.equal(bundle.machine.capabilities.checked, false)
  assert.deepEqual(bundle.policies.map(item => item.hash), ['d'.repeat(64), 'e'.repeat(64)])
})

test('skipped or over-limit output hashes are stated, not silently dropped', () => {
  const stage = delivery().stages[0]
  const bundle = reproBundleOf({
    delivery: delivery({
      stages: [{
        ...stage,
        results: [{
          id: 'e1',
          grant: grant(),
          outputs: [{ path: 'a.js', bytes: 1, sha256: 'c'.repeat(64) }],
          outputsSkipped: [{ path: 'big.bin', reason: 'too-large' }],
          outputsOmitted: 3,
        }],
      }],
    }),
  })
  assert.deepEqual(bundle.outputsSkipped, [{ stage: 1, path: 'big.bin', reason: 'too-large' }])
  assert.equal(bundle.outputsOmitted, 3)
  assert.equal(bundle.outputsComplete, false)
})

test('a delivery without grants still yields a bundle without invented facts', () => {
  const bundle = reproBundleOf({ delivery: delivery({ stages: [{ index: 1, title: '实现', results: [{ id: 'e1' }], verdicts: [], proof: null }] }) })
  assert.equal(bundle.machine, null)
  assert.deepEqual(bundle.policies, [])
  assert.deepEqual(bundle.outputs, [])
  assert.deepEqual(bundle.rerun, { where: '/tmp/work', commands: [] })
  assert.equal(reproBundleOf({ delivery: null }), null)
})

test('the bundle carries the skill and MCP fingerprints the turn loaded', () => {
  const base = delivery()
  base.stages[0].results[0].sources = {
    skills: [{ name: 'executor', sha256: 'd'.repeat(64) }],
    mcp: { sha256: 'e'.repeat(64) },
  }
  const bundle = reproBundleOf({ delivery: base })
  assert.deepEqual(bundle.sources, [{
    stage: 1,
    turnId: 'turn-1',
    skills: [{ name: 'executor', sha256: 'd'.repeat(64) }],
    mcp: { sha256: 'e'.repeat(64) },
  }])
})
