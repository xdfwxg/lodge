import assert from 'node:assert/strict'
import test from 'node:test'
import { appendFriction, FRICTION_LIMIT, frictionEntry } from './friction.js'

test('a friction entry names who, where and what was blocked', () => {
  const entry = frictionEntry({ stage: 1, memberId: 'executor', kind: 'read-boundary', detail: '/other/room/x.txt' })
  assert.equal(entry.stage, 1)
  assert.equal(entry.memberId, 'executor')
  assert.equal(entry.kind, 'read-boundary')
  assert.equal(entry.detail, '/other/room/x.txt')
  assert.equal(typeof entry.at, 'number')
})

test('the ledger keeps the newest entries and never grows without bound', () => {
  let list = []
  for (let index = 0; index < FRICTION_LIMIT + 5; index += 1) {
    list = appendFriction(list, frictionEntry({ detail: `#${index}` }))
  }
  assert.equal(list.length, FRICTION_LIMIT)
  assert.equal(list.at(-1).detail, `#${FRICTION_LIMIT + 4}`)
})

test('detail is clipped and a missing list starts empty', () => {
  assert.equal(appendFriction(undefined, frictionEntry({ detail: 'x'.repeat(400) })).length, 1)
  assert.equal(frictionEntry({ detail: 'x'.repeat(400) }).detail.length, 300)
})
