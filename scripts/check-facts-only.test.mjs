import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ALLOWED, directDispatchHits, scan, wiringFailures } from './check-facts-only.mjs'

test('the scanner sees every direct dispatch form', () => {
  const hits = directDispatchHits([
    'await sendToMember(id, text)',
    'handoffTrigger({ to })',
    'live.startStage(room, index)',
    'review.requestReview(stage)',
  ].join('\n'))
  assert.equal(hits.length, 4)
})

test('a new file that dispatches directly is refused; an executor on the allowlist is not', () => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-facts-'))
  try {
    mkdirSync(join(root, 'server/crew/rooms/studio/runtime'), { recursive: true })
    writeFileSync(join(root, 'server/crew/rooms/studio/runtime/new-path.js'), 'await sendToMember(id, text)\n')
    const first = scan({ rootDir: root })
    assert.equal(first.failures.length, 1)
    assert.match(first.failures[0].file, /new-path\.js/)

    writeFileSync(join(root, 'server/crew/rooms/studio/runtime/stage.js'), 'await handoffTrigger({})\n')
    const second = scan({ rootDir: root })
    assert.deepEqual(second.failures.map(item => item.file), ['server/crew/rooms/studio/runtime/new-path.js'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the real tree has no unregistered direct dispatch and keeps the queue wiring', () => {
  assert.deepEqual(scan().failures, [])
  assert.deepEqual(wiringFailures(), [])
  assert.ok(Object.keys(ALLOWED).length > 0)
})
