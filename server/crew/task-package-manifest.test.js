import assert from 'node:assert/strict'
import test from 'node:test'
import { TASK_PACKAGE_SCHEMA_VERSION, taskContentHashOf, taskPackageOf } from './task-package.js'
import { recordTaskPackage, taskPackageFactOf, taskPackageManifestOf } from './task-package-manifest.js'

const room = {
  id: 'room-1',
  roomType: 'studio',
  goal: '把导出做出来',
  stages: [{
    title: '实现导出',
    state: 'active',
    kind: 'deliverable',
    behavior: 'change',
    deliverable: '导出按钮能用',
    clauseIds: ['c1'],
  }],
  plan: {
    done: ['导出按钮能用'],
    contract: {
      outcomes: [{ id: 'c1', statement: '导出按钮能用', observable: '点导出会下载 CSV' }],
      boundaries: [],
      nonGoals: [],
      assumptions: [],
    },
  },
  members: [],
}

test('the manifest is the task content snapshot, keyed by its own hash', () => {
  const task = taskPackageOf({ room, memberId: 'worker', stageIndex: 0 })
  const manifest = taskPackageManifestOf(task, { at: 1234 })

  assert.equal(manifest.packageSchemaVersion, TASK_PACKAGE_SCHEMA_VERSION)
  assert.equal(manifest.taskContentHash, task.taskContentHash)
  assert.equal(taskContentHashOf(manifest.content), manifest.taskContentHash)
  assert.equal(manifest.createdAt, 1234)
  assert.equal('memberId' in manifest.content, false)
  assert.equal('assignmentId' in manifest.content, false)
})

test('worker and verifier share one manifest key; role facts stay out of it', () => {
  const worker = taskPackageOf({ room, memberId: 'worker', stageIndex: 0, assignmentId: 'a-1' })
  const verifier = taskPackageOf({ room, memberId: 'verifier', stageIndex: 0, assignmentId: 'a-2' })
  const first = taskPackageFactOf(worker)
  const second = taskPackageFactOf(verifier)

  assert.equal(first.type, 'task.package')
  assert.equal(first.idempotencyKey, `task.package:${worker.taskContentHash}`)
  assert.equal(second.idempotencyKey, first.idempotencyKey)
  assert.deepEqual(second.payload.content, first.payload.content)
})

test('recording writes the snapshot once and refuses a package with no content', () => {
  const seen = new Set()
  const calls = []
  const store = {
    appendEvent: (roomId, type, payload, options = {}) => {
      calls.push({ roomId, type, payload, options })
      if (seen.has(options.idempotencyKey)) return null
      seen.add(options.idempotencyKey)
      return { roomId, type, payload, ...options }
    },
  }
  assert.equal(recordTaskPackage({
    store,
    roomId: 'room-1',
    task: { identity: { roomId: 'room-1' } },
  }), null)

  const task = taskPackageOf({ room, memberId: 'worker', stageIndex: 0 })
  const first = recordTaskPackage({ store, roomId: 'room-1', task })
  const second = recordTaskPackage({ store, roomId: 'room-1', task })

  assert.equal(first.type, 'task.package')
  assert.equal(second, null)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].options.idempotencyKey, `task.package:${task.taskContentHash}`)
})
