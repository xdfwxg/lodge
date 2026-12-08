import assert from 'node:assert/strict'
import test from 'node:test'
import { CAPABILITY_STATE, capabilityStateOf, renderStateOf, visionStateOf } from './capability-state.js'

test('a positive declaration is available; false only means unavailable when it was checked', () => {
  assert.equal(capabilityStateOf({ value: true, checked: false }), CAPABILITY_STATE.available)
  assert.equal(capabilityStateOf({ value: false, checked: true }), CAPABILITY_STATE.unavailable)
  assert.equal(capabilityStateOf({ value: false, checked: false }), CAPABILITY_STATE.unknown)
  assert.equal(capabilityStateOf({}), CAPABILITY_STATE.unknown)
})

test('vision keeps unknown separate from unavailable', () => {
  assert.equal(visionStateOf({ body: { capabilities: { images: true } } }), CAPABILITY_STATE.available)
  assert.equal(visionStateOf({ body: { capabilities: { images: false, imagesChecked: true } } }), CAPABILITY_STATE.unavailable)
  // 老房间没有 imagesChecked：没测过，不是“看不到”。
  assert.equal(visionStateOf({ body: { capabilities: { images: false } } }), CAPABILITY_STATE.unknown)
  assert.equal(visionStateOf({}), CAPABILITY_STATE.unknown)
})

test('render facts map null to unavailable and undefined to unknown', () => {
  assert.deepEqual(renderStateOf({ svg: true, html: false, raster: true }), {
    svg: 'available',
    html: 'unavailable',
    raster: 'available',
  })
  assert.deepEqual(renderStateOf(null), {
    svg: 'unavailable',
    html: 'unavailable',
    raster: 'unavailable',
  })
  assert.deepEqual(renderStateOf(undefined), {
    svg: 'unknown',
    html: 'unknown',
    raster: 'unknown',
  })
  // 已经是状态字符串的原样通过，旧调用方传布尔值也能读。
  assert.deepEqual(renderStateOf({ svg: 'available', html: 'unknown' }), {
    svg: 'available',
    html: 'unknown',
    raster: 'unknown',
  })
})
