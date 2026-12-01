import assert from 'node:assert/strict'
import test from 'node:test'
import { reproBundleText } from './repro-bundle.js'

const delivery = () => ({
  roomId: 'room-1',
  name: '导出按钮',
  goal: '做完导出',
  completedAt: 1000,
  commit: 'abcdef123456',
  workspacePath: '/tmp/work',
  stages: [{
    index: 1,
    title: '实现',
    results: [{
      id: 'e1',
      turnId: 'turn-1',
      grant: {
        work: 'read-write',
        read: 'allowlist',
        network: 'proxy',
        backend: 'seatbelt',
        osBuild: '24A335',
        policyHash: 'a'.repeat(64),
        capabilities: { checked: true, schema: 1, version: 3, hash: 'b'.repeat(64), gaps: [] },
      },
      outputs: [{ path: 'src/a.js', bytes: 12, sha256: 'c'.repeat(64) }],
    }],
    verdicts: [{ checks: [{ command: 'npm test' }] }],
    proof: { entry: 'npm test' },
  }],
})

test('the repro bundle text is the same facts a reader can check', () => {
  const text = reproBundleText({ id: 'room-1', name: '导出按钮', goal: '做完导出' }, delivery())
  const bundle = JSON.parse(text)
  assert.equal(bundle.schema, 1)
  assert.equal(bundle.machine.osBuild, '24A335')
  assert.equal(bundle.policies[0].hash, 'a'.repeat(64))
  assert.deepEqual(bundle.outputs, [{ stage: 1, path: 'src/a.js', bytes: 12, sha256: 'c'.repeat(64) }])
  assert.deepEqual(bundle.rerun, { where: '/tmp/work', commands: ['npm test'] })
})

test('no delivery means no bundle', () => {
  assert.equal(reproBundleText({}, null), '')
})
