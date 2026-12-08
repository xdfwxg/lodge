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

test('vision requirements split executor inputs from verifier evidence', () => {
  const contract = {
    outcomes: [
      { id: 'eye', acceptance: { kind: 'evidence', examples: [{ input: '看图', expect: '完整' }] } },
      { id: 'human', acceptance: { kind: 'judgment', why: '人看' } },
    ],
  }
  const evidenceOutput = visionRequirementOf({
    plan: {
      inputs: [],
      stages: [{ clauseIds: ['eye'], packages: [{ clauseIds: ['eye'], files: ['assets/bird.png'] }] }],
    },
    contract,
  })
  assert.deepEqual(evidenceOutput, { workerInput: false, verifierEvidence: true })

  const humanOutput = visionRequirementOf({
    plan: {
      inputs: [],
      stages: [{ clauseIds: ['human'], packages: [{ clauseIds: ['human'], files: ['assets/bird.png'] }] }],
    },
    contract,
  })
  assert.deepEqual(humanOutput, { workerInput: false, verifierEvidence: false })

  const inputOnly = visionRequirementOf({
    plan: {
      inputs: ['assets/source.png'],
      stages: [{ clauseIds: ['human'], packages: [{ clauseIds: ['human'], files: ['src/a.js'] }] }],
    },
    contract,
  })
  assert.deepEqual(inputOnly, { workerInput: true, verifierEvidence: false })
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
