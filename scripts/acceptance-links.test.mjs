import assert from 'node:assert/strict'
import test from 'node:test'
import { bareTestNames, linkedTests } from './acceptance-links.mjs'

test('only table rows count as coverage claims', () => {
  const text = [
    '| 能力 | 自动用例 |',
    '| --- | --- |',
    '| 建房 | `server/crew/rooms/create/room-create.test.js` |',
    '',
    '- 2026-12-04：`review-flow.test.js` 锁住（历史记录，不是覆盖声明）',
  ].join('\n')
  assert.deepEqual(linkedTests(text), ['server/crew/rooms/create/room-create.test.js'])
})

test('duplicate citations collapse and commands are ignored', () => {
  const text = [
    '| A | `server/a.test.js`、`server/a.test.js`、`npm run check:sandbox` |',
    '| B | `e2e/home.spec.mjs` |',
  ].join('\n')
  assert.deepEqual(linkedTests(text), ['server/a.test.js', 'e2e/home.spec.mjs'])
})

test('a bare file name is reported instead of resolving to the repo root', () => {
  assert.deepEqual(bareTestNames(['review-flow.test.js', 'server/review-flow.test.js']), ['review-flow.test.js'])
})
