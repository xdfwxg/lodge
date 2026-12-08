import assert from 'node:assert/strict'
import test from 'node:test'
import { capabilityEnvelopeOf, renderToolAvailabilityOf, stableCapabilitiesOf } from './capability-envelope.js'

const room = {
  workspace: { capabilities: { vcs: 'git', isolation: 'worktree', candidate: true } },
  render: { svg: true, html: true, raster: true },
}
const member = {
  toolSurface: ['read', 'write'],
  permissions: { read: true, write: true, exec: false },
  approval: 'ask',
  body: { capabilities: { images: true, imagesChecked: true } },
}

test('the envelope projects room and member facts without inventing any', () => {
  const envelope = capabilityEnvelopeOf({ room, member })
  assert.equal(envelope.version, 1)
  assert.deepEqual(envelope.workspace, room.workspace.capabilities)
  assert.deepEqual(envelope.render, { svg: 'available', html: 'available', raster: 'available' })
  assert.equal(envelope.vision, 'available')
  assert.deepEqual(envelope.role, {
    toolSurface: ['read', 'write'],
    permissions: { read: true, write: true, exec: false },
    approval: 'ask',
  })
})

test('the task-content capability subset is shared across members', () => {
  const worker = capabilityEnvelopeOf({
    room,
    member: { ...member, body: { capabilities: { images: true, imagesChecked: true } } },
  })
  const verifier = capabilityEnvelopeOf({
    room,
    member: { ...member, body: { capabilities: { images: false, imagesChecked: true } } },
  })
  assert.notEqual(worker.vision, verifier.vision)
  assert.deepEqual(stableCapabilitiesOf(worker), stableCapabilitiesOf(verifier))
  // 稳定部分只有 workspace / render / version；成员级字段不能进任务身份。
  assert.deepEqual(Object.keys(stableCapabilitiesOf(worker)).sort(), ['render', 'version', 'workspace'])
})

test('render tools follow the capability state, not a static list', () => {
  const available = { render: { svg: 'available', html: 'available', raster: 'available' } }
  assert.deepEqual(renderToolAvailabilityOf(available), { renderImage: true, compareImages: true })
  const htmlOnly = { render: { svg: 'unavailable', html: 'available', raster: 'available' } }
  assert.deepEqual(renderToolAvailabilityOf(htmlOnly), { renderImage: true, compareImages: false })
  const none = { render: { svg: 'unavailable', html: 'unavailable', raster: 'unavailable' } }
  assert.deepEqual(renderToolAvailabilityOf(none, { hasBin: true, hasBase: true }), { renderImage: false, compareImages: false })
  const unknown = { render: { svg: 'unknown', html: 'unknown', raster: 'unknown' } }
  assert.deepEqual(renderToolAvailabilityOf(unknown, { hasBin: true, hasBase: true }), { renderImage: true, compareImages: true })
  assert.deepEqual(renderToolAvailabilityOf(unknown, { hasBin: false, hasBase: true }), { renderImage: true, compareImages: false })
  assert.deepEqual(renderToolAvailabilityOf(unknown), { renderImage: false, compareImages: false })
})
