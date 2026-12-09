import assert from 'node:assert/strict'
import test from 'node:test'
import { ensureInstanceReady, instancesAtNeed } from './instances.js'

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

test('an available engine is used as-is, without registering it again', async () => {
  let ensured = 0
  const engine = { ensureEngine: async () => { ensured += 1 }, instances: async () => [] }
  const list = [instance('pi')]
  const ready = await ensureInstanceReady({ engine, instances: list, instance: list[0] })
  assert.equal(ensured, 0)
  assert.deepEqual(ready, { instances: list, instance: list[0], error: null })
})

test('an unregistered engine is registered once and re-read from the base', async () => {
  const before = [instance('pi', 'unknown')]
  const after = [instance('pi')]
  const calls = []
  const engine = {
    ensureEngine: async id => { calls.push(id); return { instance: { id } } },
    instances: async () => after,
  }
  const ready = await ensureInstanceReady({ engine, instances: before, instance: before[0] })
  assert.deepEqual(calls, ['pi'])
  assert.deepEqual(ready.instances, after)
  assert.deepEqual(ready.instance, after[0])
  assert.equal(ready.error, null)
})

test('a registration that fails says what this machine can actually use', async () => {
  const before = [instance('pi', 'unsupported'), instance('claude')]
  const engine = { ensureEngine: async () => ({ error: '起不来' }), instances: async () => [] }
  const ready = await ensureInstanceReady({ engine, instances: before, instance: before[0] })
  assert.match(ready.error, /起不来/)
  assert.match(ready.error, /claude/)
  assert.deepEqual(ready.instances, before, '失败时保留原列表')
})

test('an engine without the registration port is left alone', async () => {
  const list = [instance('pi', 'unknown')]
  const ready = await ensureInstanceReady({ engine: {}, instances: list, instance: list[0] })
  assert.deepEqual(ready, { instances: list, instance: list[0], error: null })
})
