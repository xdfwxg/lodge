import assert from 'node:assert/strict'
import test from 'node:test'
import { findUndeclaredIdentifiers } from './check-undef.mjs'

const names = source => findUndeclaredIdentifiers({ source }).map(item => item.name)

test('a name that was never declared is reported', () => {
  assert.deepEqual(
    names('const stop = () => { emit?.("room", room) }'),
    ['emit', 'room'],
  )
})

test('imports, parameters, declarations and destructuring count as declared', () => {
  assert.deepEqual(names([
    'import { emit } from "./bus.js"',
    'const room = { stages: [] }',
    'export const f = ({ stage, title = "x" }, ...rest) => {',
    '  const [first, ...others] = rest',
    '  for (let index = 0; index < stage; index += 1) { index }',
    '  for (const item of others) { item }',
    '  try { title } catch (error) { error }',
    '  return { first, f: emit, room }',
    '}',
  ].join('\n')), [])
})

test('property names and member access are not references', () => {
  assert.deepEqual(
    names('const value = { emit: 1, room: 2 }; value.emit; value["room"]'),
    [],
  )
})

test('a shorthand property is a reference to a declared local', () => {
  assert.deepEqual(names('const emit = 1; const bag = { emit }'), [])
  assert.deepEqual(names('const bag = { emit }'), ['emit'])
})

test('var hoists out of blocks; a nested function keeps its own scope', () => {
  assert.deepEqual(names('const f = () => { if (true) { var later = 1 } return later }'), [])
  assert.deepEqual(names('const outer = (room) => { const inner = () => room }; inner(1)'), ['inner'])
  assert.deepEqual(names('const f = (room) => { const inner = (stage) => room + stage; return inner(1) }'), [])
})

test('an exported local that does not exist is a parse error, not a silent pass', () => {
  assert.throws(() => names('export { missing }'), /not defined/)
  assert.deepEqual(names('export { missing } from "./other.js"'), [])
})

test('class methods see their own parameters and the class name', () => {
  assert.deepEqual(names([
    'class Stop {',
    '  constructor(room) { this.room = room }',
    '  show(stage) { return this.room.name + stage }',
    '  static of(room) { return new Stop(room) }',
    '}',
  ].join('\n')), [])
})

test('optional chaining and nullish values keep the name a reference', () => {
  assert.deepEqual(names('const f = () => missing?.name ?? "none"'), ['missing'])
})
