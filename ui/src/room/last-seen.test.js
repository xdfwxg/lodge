import assert from 'node:assert/strict'
import test from 'node:test'
import { lastSeenKeyOf, lastSeenSummaryOf, maxAtOf, readCursor, writeCursor } from './last-seen.js'

const review = (at, stageIndex, passed = true) => ({ kind: 'review', at, stageIndex, status: 'done', passed })

test('a first visit has no “since last time” line', () => {
  assert.equal(lastSeenSummaryOf({ items: [review(3, 0)], cursor: null }), '')
})

test('the summary counts passed steps after the cursor', () => {
  const items = [review(1, 0), review(3, 0), review(5, 1), review(7, 2, false)]
  assert.equal(lastSeenSummaryOf({ items, cursor: 2 }), '上次之后：2 步完成')
  assert.equal(lastSeenSummaryOf({ items, cursor: 6 }), '')
})

test('a failed review is not a finished step', () => {
  assert.equal(lastSeenSummaryOf({ items: [review(9, 0, false)], cursor: 1 }), '')
})

test('one step appears once even when it was reviewed more than once', () => {
  const items = [review(4, 0), review(5, 0), review(6, 1)]
  assert.equal(lastSeenSummaryOf({ items, cursor: 0 }), '上次之后：2 步完成')
})

test('items without a timestamp never count', () => {
  const items = [{ kind: 'review', at: null, stageIndex: 0, status: 'done', passed: true }]
  assert.equal(lastSeenSummaryOf({ items, cursor: 0 }), '')
})

test('decisions and blocks that still wait are counted together', () => {
  const items = [
    { kind: 'decision', at: 2, status: 'running' },
    { kind: 'block', at: 3, status: 'blocked' },
    { kind: 'block', at: 1, status: 'blocked' },
    { kind: 'decision', at: 4, status: 'done' },
  ]
  assert.equal(lastSeenSummaryOf({ items, cursor: 1 }), '上次之后：2 件事等你')
})

test('finished steps and waiting items share one line', () => {
  const items = [
    review(2, 0),
    { kind: 'decision', at: 4, status: 'running' },
  ]
  assert.equal(lastSeenSummaryOf({ items, cursor: 1 }), '上次之后：1 步完成 · 1 件事等你')
})

test('the cursor round-trips through storage and a missing key is not zero', () => {
  const storage = new Map()
  const fake = {
    getItem: key => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, value),
  }
  const key = lastSeenKeyOf('room-1', 'goal-1')
  assert.equal(readCursor(fake, key), null)
  writeCursor(fake, key, 1796553994323)
  assert.equal(readCursor(fake, key), 1796553994323)
  assert.equal(storage.get(key), '1796553994323')
})

test('broken storage degrades to no summary', () => {
  const broken = {
    getItem: () => { throw new Error('denied') },
    setItem: () => { throw new Error('denied') },
  }
  assert.equal(readCursor(broken, 'k'), null)
  assert.doesNotThrow(() => writeCursor(broken, 'k', 3))
})

test('the cursor is the latest timestamp in the room', () => {
  assert.equal(maxAtOf([{ at: 3 }, { at: 9 }, { at: 7 }]), 9)
  assert.equal(maxAtOf([]), 0)
  assert.equal(maxAtOf([{ at: null }, {}]), 0)
})
