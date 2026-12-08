import assert from 'node:assert/strict'
import test from 'node:test'
import { chatMemberRefs, pickVerifierEngine } from './provision.js'
import { planNeedsVision, probeVisionForGoal, probeVisionForTask } from '../../vision.js'

const instance = (id, engine, available = true, images = false) => ({
  id,
  engine,
  available,
  models: { default: `${id}-model`, options: [] },
  capabilities: { images, approvalReview: true, tools: true, contracts: true },
})

test('an image goal probes engines that have not declared vision', async () => {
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
  const next = await probeVisionForGoal({
    engine,
    instances: list,
    goal: '<attached-image path="/base/a.png" name="a.png" /> 修一下',
  })
  assert.deepEqual(probed, ['claude'])
  assert.equal(next.find(item => item.id === 'claude').capabilities.images, true)
})

test('a checked-false image capability is not probed again', async () => {
  const engine = { probeVision: async () => { throw new Error('should not run') }, instances: async () => [] }
  const checked = {
    ...instance('codex', 'codex', true, false),
    capabilities: { images: false, imagesChecked: true, approvalReview: true, tools: true, contracts: true },
  }
  const next = await probeVisionForGoal({ engine, instances: [checked], goal: '<attached-image path="/base/a.png" />' })
  assert.deepEqual(next, [checked])
})

test('a goal without an image does not run a vision probe', async () => {
  const engine = { probeVision: async () => { throw new Error('should not run') }, instances: async () => [] }
  const instances = [instance('claude', 'claude', true, false)]
  const next = await probeVisionForGoal({ engine, instances, goal: '写一份说明' })
  assert.equal(next, instances)
})

test('a plan that delivers or consumes an image needs a vision probe', () => {
  assert.equal(planNeedsVision({ inputs: ['assets/bird.png'], stages: [] }), true)
  assert.equal(planNeedsVision({
    inputs: [],
    stages: [{ packages: [{ files: ['assets/bird-fixed.svg'] }] }],
  }), true)
  // 交付物写在句子里也认：只找扩展名，不猜任务性质。
  assert.equal(planNeedsVision({
    stages: [{ deliverable: 'assets/bird-fixed.svg：矢量重画的鸟', packages: [] }],
  }), true)
  assert.equal(planNeedsVision({ inputs: ['src/a.js'], stages: [{ packages: [{ files: ['src/b.js'] }] }] }), false)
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

test('the verifier gets eyes before a second vendor', () => {
  const chosen = pickVerifierEngine([
    instance('claude', 'claude', true, true),
    instance('openai', 'openai', true, false),
  ], new Set(['claude']))
  assert.equal(chosen, 'claude')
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

test('a verifier never gets an engine with its own or undeclared control plane', () => {
  const chosen = pickVerifierEngine([
    { ...instance('codex', 'codex', true, true), capabilities: { tools: true, contracts: true, controlHosts: ['chatgpt.com'], controlHostsDeclared: true } },
    { ...instance('unknown', 'unknown', true, true), capabilities: { tools: true, contracts: true, controlHostsDeclared: false } },
    instance('pi', 'pi', true, false),
  ], new Set(['claude']))
  assert.equal(chosen, 'pi')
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
