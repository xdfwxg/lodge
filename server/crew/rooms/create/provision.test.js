import assert from 'node:assert/strict'
import test from 'node:test'
import { chatMemberRefs, pickVerifierEngine } from './provision.js'
import { probeVisionForTask } from '../../vision.js'

const instance = (id, engine, available = true, images = false) => ({
  id,
  engine,
  available,
  models: { default: `${id}-model`, options: [] },
  capabilities: { images, approvalReview: true, tools: true, contracts: true, scope: 'exact' },
})

test('a visual task probes engines that have not declared vision', async () => {
  let list = [
    instance('claude', 'claude', true, false),
    instance('pi', 'pi', true, true),
  ]
  const probed = []
  const engine = {
    probeVision: async id => {
      probed.push(id)
      list = list.map(item => item.id === id ? { ...item, capabilities: { ...item.capabilities, images: true } } : item)
    },
    instances: async () => list,
  }
  const next = await probeVisionForTask({ engine, instances: list, visual: true })
  assert.deepEqual(probed, ['claude'])
  assert.equal(next.find(item => item.id === 'claude').capabilities.images, true)
})

test('a checked-false image capability is not probed again', async () => {
  const engine = { probeVision: async () => { throw new Error('should not run') }, instances: async () => [] }
  const checked = {
    ...instance('codex', 'codex', true, false),
    capabilities: { images: false, imagesChecked: true, approvalReview: true, tools: true, contracts: true },
  }
  const next = await probeVisionForTask({ engine, instances: [checked], visual: true })
  assert.deepEqual(next, [checked])
})

test('a task without visual input does not run a vision probe', async () => {
  const engine = { probeVision: async () => { throw new Error('should not run') }, instances: async () => [] }
  const instances = [instance('claude', 'claude', true, false)]
  const next = await probeVisionForTask({ engine, instances, visual: false })
  assert.equal(next, instances)
})

test('a visual plan probes engines that have not declared vision, before the crew is picked', async () => {
  let list = [
    instance('claude', 'claude', true, false),
    instance('pi', 'pi', true, false),
  ]
  const probed = []
  const engine = {
    probeVision: async id => {
      probed.push(id)
      list = list.map(item => item.id === id ? { ...item, capabilities: { ...item.capabilities, images: true } } : item)
    },
    instances: async () => list,
  }
  const next = await probeVisionForTask({ engine, instances: list, visual: true })
  assert.deepEqual(probed.sort(), ['claude', 'pi'])
  assert.equal(next.every(item => item.capabilities.images === true), true)
})

test('a verifier prefers a different vendor even when the same vendor can see images', () => {
  const chosen = pickVerifierEngine([
    instance('claude', 'claude', true, true),
    instance('openai', 'openai', true, false),
  ], new Set(['claude']))
  assert.equal(chosen, 'openai')
})

test('among vision instances, a different vendor still wins', () => {
  const chosen = pickVerifierEngine([
    instance('claude', 'claude', true, true),
    instance('openai', 'openai', true, true),
  ], new Set(['claude']))
  assert.equal(chosen, 'openai')
})

test('without vision, cross-vendor review stays the fallback', () => {
  const chosen = pickVerifierEngine([
    instance('claude', 'claude', true, false),
    instance('pi', 'pi', true, false),
  ], new Set(['claude']))
  assert.equal(chosen, 'pi')
})

test('unavailable instances are never chosen', () => {
  const chosen = pickVerifierEngine([
    instance('claude', 'claude', false, true),
    instance('pi', 'pi', false, true),
  ], new Set())
  assert.equal(chosen, null)
})

test('an engine that cannot run tools or ask is never picked for review', () => {
  const chosen = pickVerifierEngine([
    { ...instance('claude', 'claude', true, true), capabilities: { images: true, approvalReview: false, tools: false, contracts: true } },
    instance('pi', 'pi', true, false),
    instance('openai', 'openai', true, false),
  ], new Set(['pi']))
  assert.equal(chosen, 'openai', 'the tool-less engine is skipped even though it has vision')
})

test('a verifier can use an engine with its own control plane', () => {
  const chosen = pickVerifierEngine([
    { ...instance('codex', 'codex', true, true), capabilities: { tools: true, contracts: true, controlHosts: ['chatgpt.com'], controlHostsDeclared: true } },
    { ...instance('unknown', 'unknown', true, true), capabilities: { tools: true, contracts: true, controlHostsDeclared: false } },
    instance('pi', 'pi', true, false),
  ], new Set(['claude']))
  assert.equal(chosen, 'codex')
})

test('a coarse-scope engine can still be picked for review', () => {
  const coarse = {
    ...instance('claude', 'claude', true, false),
    capabilities: { images: false, approvalReview: true, tools: true, contracts: true, scope: 'coarse' },
  }
  const chosen = pickVerifierEngine([
    coarse,
    instance('pi', 'pi', true, false),
  ], new Set(['pi']))
  assert.equal(chosen, 'claude', '角色边界靠副本和门禁，不按工具面收窄方式排除引擎')
  assert.equal(pickVerifierEngine([coarse], new Set()), 'claude')
})

test('a chat room keeps every member and its host in the base group, even while aligning', () => {
  const refs = chatMemberRefs({
    align: true,
    modeId: 'chat',
    leadRef: 'lead',
    memberRefs: ['lead', 'worker', 'verifier'],
    extraRefs: ['host'],
  })
  assert.deepEqual(refs, ['lead', 'worker', 'verifier', 'host'])
})

test('only a studio alignment narrows the base group to the planner', () => {
  const refs = chatMemberRefs({
    align: true,
    modeId: 'studio',
    leadRef: 'lead',
    memberRefs: ['lead', 'worker', 'verifier'],
    extraRefs: ['host'],
  })
  assert.deepEqual(refs, ['lead'])
})
