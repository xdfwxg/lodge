import assert from 'node:assert/strict'
import test from 'node:test'
import { decideStart } from './start-decision.js'

const room = overrides => ({
  id: 'room-1',
  stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
  ...overrides,
})
const lead = { id: 'planner' }
const worker = { id: 'executor' }

test('a submitted plan starts the active stage directly', () => {
  assert.deepEqual(decideStart({ room: room(), plan: {}, workers: [worker], lead, worker }), {
    action: 'start-stage',
    stageIndex: 0,
  })
})

test('no active stage and a plan means there is nothing to start', () => {
  assert.deepEqual(decideStart({
    room: room({ stages: [{ title: '实现', state: 'passed' }] }),
    plan: {},
    workers: [worker],
    lead,
    worker,
  }), { action: 'none' })
})

test('multiple workers without alignment go straight to dispatch', () => {
  assert.equal(decideStart({ room: room(), plan: null, workers: [worker, { id: 'w2' }], lead, worker }).action, 'start-stage')
})

test('alignment goes to the lead; a single worker goes to the worker', () => {
  assert.deepEqual(decideStart({ room: room(), plan: null, align: true, workers: [worker], lead, worker }), {
    action: 'send',
    stageIndex: 0,
    targetMemberId: 'planner',
    intent: 'align',
    align: true,
  })
  assert.deepEqual(decideStart({ room: room(), plan: null, align: false, workers: [worker], lead, worker }), {
    action: 'send',
    stageIndex: 0,
    targetMemberId: 'executor',
    intent: 'handoff',
    align: false,
  })
})

test('a missing target produces no command', () => {
  assert.equal(decideStart({ room: room(), plan: null, align: true, workers: [], lead: null, worker }).action, 'none')
})
