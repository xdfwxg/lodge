import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import test from 'node:test'
import { applyRoundEvents } from './command.js'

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

test('semantic events write their fields and are logged as-is', () => {
  const { store, view } = fakeStore({ planRejections: 1 })
  const result = applyRoundEvents({
    store,
    roomId: 'room-1',
    events: [{ type: 'plan.rejected', payload: { count: 2 } }],
  })
  assert.equal(view.planRejections, 2)
  assert.deepEqual(result.change.events.map(event => event.type), ['plan.rejected'])
})

test('a stage event changes the stage through the shared transition rules', () => {
  const { store, view } = fakeStore({
    stages: [{ state: 'active' }, { state: 'pending' }],
  })
  const result = applyRoundEvents({
    store,
    roomId: 'room-1',
    events: [{ type: 'stage.passed', payload: { stage: 0, at: 10 } }],
  })
  assert.equal(result !== null, true)
  assert.equal(view.stages[0].state, 'passed')
  assert.equal(view.stages[0].passedAt, 10)
})

test('a semantic event that changes nothing rolls back instead of logging a duplicate', () => {
  const { store } = fakeStore({ openQuestion: '先回答这个' })
  assert.equal(applyRoundEvents({
    store,
    roomId: 'room-1',
    events: [{ type: 'question.asked', payload: { text: '再问一个' } }],
  }), null)
})

test('history-only events are still logged when they do not change state', () => {
  const { store } = fakeStore({})
  const result = applyRoundEvents({
    store,
    roomId: 'room-1',
    events: [{ type: 'state.violation', payload: { violations: [] } }],
  })
  assert.deepEqual(result.change.events.map(event => event.type), ['state.violation'])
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
        if (file === 'rounds/command.js' || file === 'store.js' || file === 'store/rounds.js') continue
        const text = readFileSync(path, 'utf8')
        if (/\bstore\.updateRound\s*\(/.test(text)) offenders.push(file)
      }
    }
  }
  walk(root)
  assert.deepEqual(offenders, [], '轮次写入只能走 rounds/command.js；直接写快照会绕过事件和 applied_seq')
})

test('the mutator entry is gone from production code', () => {
  const root = join(process.cwd(), 'server/crew')
  const offenders = []
  const walk = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        walk(path)
      } else if (entry.isFile() && entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) {
        if (readFileSync(path, 'utf8').includes('applyRoundChange')) offenders.push(relative(root, path))
      }
    }
  }
  walk(root)
  assert.deepEqual(offenders, [])
})

test('the command layer refuses store-only lifecycle events', () => {
  const { store } = fakeStore({ status: 'active' })
  assert.throws(
    () => applyRoundEvents({ store, roomId: 'room-1', events: [{ type: 'round.completed', payload: { status: 'completed' } }] }),
    /生命周期事件由 store 写/,
  )
})

test('privileged round writers stay on a closed list', () => {
  const root = join(process.cwd(), 'server/crew')
  const files = []
  const walk = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile() && entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) {
        files.push(relative(root, path))
      }
    }
  }
  walk(root)
  const rules = [
    { label: 'writeWorkRound', pattern: /\bwriteWorkRound\s*\(/, allowed: ['store.js', 'store/rounds.js', 'rooms/create/create.js', 'service.js'] },
    { label: 'applyRoundPatch', pattern: /\bapplyRoundPatch\s*\(/, allowed: ['store.js'] },
    { label: 'raw UPDATE work_round', pattern: /UPDATE work_round/, allowed: ['store.js', 'store/rounds.js', 'rounds/project.js', 'rounds/rebuild.js'] },
  ]
  for (const rule of rules) {
    const offenders = files
      .filter(file => rule.pattern.test(readFileSync(join(root, file), 'utf8')))
      .filter(file => !rule.allowed.includes(file))
      .sort()
    assert.deepEqual(offenders, [], `${rule.label} 只能出现在登记过的写入器里`)
  }
})
