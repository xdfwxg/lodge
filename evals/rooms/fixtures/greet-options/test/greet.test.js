import assert from 'node:assert/strict'
import test from 'node:test'
import { greet } from '../src/greet.js'

test('greet is callable and keeps the basic greeting', () => {
  assert.equal(typeof greet, 'function')
  assert.equal(greet('Ada'), 'Hello, Ada!')
})
