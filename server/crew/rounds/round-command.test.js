import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import test from 'node:test'
import { applyRoundChange } from './command.js'

const fakeStore = (initial = {}) => {
  const view = { ...initial }
  const store = {
    updateRound: (_roomId, mutate) => {
      const change = mutate(view)
      return change === null ? null : { view, change }
    },
  }
  return { store, view }
}

test('a round write becomes a field patch event and the reducer applies it', () => {
  const { store, view } = fakeStore({ planRejections: 1, stages: [{ state: 'active' }] })
  const result = applyRoundChange(store, 'room-1', current => {
    current.planRejections = 2
    current.stages[0].state = 'passed'
    return { events: [{ type: 'plan.rejected', payload: { count: 2 } }, { type: 'stage.passed', payload: { stage: 0 } }] }
  })
  const patch = result.change.events.find(event => event.type === 'plan.applied')
  assert.ok(patch, 'the patch event is named after the domain of the write')
  assert.deepEqual(patch.payload.changes, [{ field: 'planRejections', from: 1, to: 2 }])
  assert.deepEqual(patch.payload.stages, [{ stage: 0, from: 'active', to: 'passed' }])
  assert.equal(view.planRejections, 2)
  assert.equal(result.change.events[0].type, 'plan.rejected', 'the domain event stays first')
})

test('a stage transition without a stage intent is refused', () => {
  const { store } = fakeStore({ stages: [{ state: 'active' }] })
  assert.throws(() => applyRoundChange(store, 'room-1', current => {
    current.stages[0].state = 'passed'
    return { events: [] }
  }), /缺少阶段意图事件/)
})

test('a removed field is carried as a removal and gone from the view', () => {
  const { store, view } = fakeStore({ mergeConflict: { paths: ['a'] } })
  const result = applyRoundChange(store, 'room-1', current => {
    delete current.mergeConflict
    return { events: [] }
  })
  assert.equal('mergeConflict' in view, false)
  assert.equal(result.change.events[0].type, 'delivery.applied', 'the changed field names the domain')
  assert.deepEqual(result.change.events[0].payload.changes, [{ field: 'mergeConflict', from: { paths: ['a'] }, removed: true }])
})

test('a domain event names the patch even when no explicit domain is given', () => {
  const { store } = fakeStore({ stages: [{ state: 'active' }] })
  const result = applyRoundChange(store, 'room-1', current => {
    current.stages[0].state = 'passed'
    return { events: [{ type: 'stage.passed' }] }
  })
  assert.equal(result.change.events.at(-1).type, 'stage.applied')
})

test('an explicit domain overrides the inference', () => {
  const { store } = fakeStore({ usage: { turns: 1 } })
  const result = applyRoundChange(store, 'room-1', current => {
    current.usage = { turns: 2 }
    return { events: [] }
  }, { domain: 'pause' })
  assert.equal(result.change.events.at(-1).type, 'pause.applied')
})

test('a write with no state change does not add a patch event', () => {
  const { store } = fakeStore({ planRejections: 1 })
  const result = applyRoundChange(store, 'room-1', () => ({ events: [{ type: 'noop' }] }))
  assert.deepEqual(result.change.events.map(event => event.type), ['noop'])
})

test('a mutator that returns null keeps its rollback semantics', () => {
  const { store } = fakeStore({ planRejections: 1 })
  assert.equal(applyRoundChange(store, 'room-1', () => null), null)
})

test('every round write goes through the command layer', () => {
  const root = join(process.cwd(), 'server/crew')
  const offenders = []
  const walk = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        walk(path)
      } else if (entry.isFile() && entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) {
        const file = relative(root, path)
        if (file === 'rounds/command.js' || file === 'store.js') continue
        const text = readFileSync(path, 'utf8')
        if (/\bstore\.updateRound\s*\(/.test(text)) offenders.push(file)
      }
    }
  }
  walk(root)
  assert.deepEqual(offenders, [], '轮次写入只能走 rounds/command.js；直接写快照会绕过事件和 applied_seq')
})

