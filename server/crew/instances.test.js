import assert from 'node:assert/strict'
import test from 'node:test'
import { instancesAtNeed } from './instances.js'

const instance = (id, state = 'available') => ({ id, engine: id, state, available: state === 'available' })

test('a known list is read as-is: no program runs', async () => {
  let probed = false
  const engine = {
    instances: async () => [instance('pi')],
    probe: async () => {
      probed = true
      return []
    },
  }
  assert.deepEqual(await instancesAtNeed(engine), [instance('pi')])
  assert.equal(probed, false)
})

test('an unchecked engine triggers one check for exactly the kinds in question', async () => {
  const calls = []
  const engine = {
    instances: async () => [instance('pi', 'unknown'), instance('claude'), instance('codex', 'unknown')],
    probe: async kinds => {
      calls.push(kinds)
      return [instance('pi'), instance('claude'), instance('codex')]
    },
  }
  const list = await instancesAtNeed(engine)
  assert.deepEqual(calls, [['pi', 'codex']])
  assert.equal(list.find(item => item.id === 'pi').state, 'available')

  calls.length = 0
  await instancesAtNeed(engine, { kinds: ['pi'] })
  assert.deepEqual(calls, [['pi']], '只检查问到的引擎')
})

test('a check that fails keeps the honest unknown state', async () => {
  const engine = {
    instances: async () => [instance('pi', 'unknown')],
    probe: async () => {
      throw new Error('down')
    },
  }
  await assert.rejects(() => instancesAtNeed(engine), /down/)
})

test('an engine without the check port is read only', async () => {
  const list = [instance('pi', 'unknown')]
  const engine = { instances: async () => list }
  assert.deepEqual(await instancesAtNeed(engine), list)
})
