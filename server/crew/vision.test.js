import assert from 'node:assert/strict'
import test from 'node:test'
import { memberVisionUpdates, syncMemberVision, visionGapOf, visionRequirementOf } from './vision.js'

const member = (id, engine, capabilities = {}) => ({
  id,
  body: { kind: 'base', engine, capabilities },
})

test('engine vision facts backfill member bodies', () => {
  const updates = memberVisionUpdates({
    members: [member('v', 'claude', { images: false, imagesChecked: false }), member('w', 'pi', {})],
    instances: [
      { id: 'claude', capabilities: { images: true, imagesChecked: true } },
      { id: 'pi', capabilities: { images: true, imagesChecked: true } },
    ],
  })
  assert.deepEqual(updates, [
    { memberId: 'v', images: true, imagesChecked: true },
    { memberId: 'w', images: true, imagesChecked: true },
  ])
  // 已经一致就不写第二次。
  assert.deepEqual(memberVisionUpdates({
    members: [member('v', 'claude', { images: true, imagesChecked: true })],
    instances: [{ id: 'claude', capabilities: { images: true, imagesChecked: true } }],
  }), [])
})

test('visionGapOf keeps unchecked and unavailable apart', () => {
  assert.equal(visionGapOf([]), 'unknown')
  assert.equal(visionGapOf([{ capabilities: {} }]), 'unknown')
  assert.equal(visionGapOf([{ capabilities: { images: false, imagesChecked: false } }]), 'unknown')
  assert.equal(visionGapOf([{ capabilities: { images: false, imagesChecked: true } }]), 'unavailable')
  assert.equal(visionGapOf([
    { capabilities: { images: false, imagesChecked: true } },
    { capabilities: { images: true, imagesChecked: true } },
  ]), 'available')
})

test('an executor needs eyes only for declared visual inputs', () => {
  // 目标带图：执行官要看输入。
  assert.deepEqual(visionRequirementOf({ goal: '<attached-image path="a.png" /> 修一下' }), { workerInput: true })
  // 方案声明了视觉输入：执行官要看输入。
  assert.deepEqual(visionRequirementOf({
    plan: { visualInputs: ['assets/source.png'], stages: [] },
  }), { workerInput: true })
  // 只写了 inputs、没标成视觉输入：不按扩展名猜。
  assert.deepEqual(visionRequirementOf({
    plan: { inputs: ['assets/source.png'], visualInputs: [], stages: [{ packages: [{ files: ['assets/report.html'] }] }] },
  }), { workerInput: false })
  // 视觉交付是输出，不是执行官的输入。
  assert.deepEqual(visionRequirementOf({
    plan: { visualInputs: [], stages: [{ clauseIds: ['out'], packages: [{ clauseIds: ['out'], files: ['out/result'] }] }] },
  }), { workerInput: false })
})

test('syncMemberVision writes the room only when a member capability changed', () => {
  let room = { id: 'room-1', members: [member('v', 'claude', { images: false, imagesChecked: false })] }
  const store = {
    readRoom: () => room,
    updateRoom: (id, mutate) => {
      const next = structuredClone(room)
      const change = mutate(next)
      if (change === null) return null
      room = next
      return room
    },
  }
  const updated = syncMemberVision({
    store,
    roomId: 'room-1',
    instances: [{ id: 'claude', capabilities: { images: true, imagesChecked: true } }],
  })
  assert.equal(updated.members[0].body.capabilities.images, true)
  assert.equal(updated.members[0].body.capabilities.imagesChecked, true)
  assert.equal(syncMemberVision({
    store,
    roomId: 'room-1',
    instances: [{ id: 'claude', capabilities: { images: true, imagesChecked: true } }],
  }), null)
})
