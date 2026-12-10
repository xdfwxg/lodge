import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { BLOCKED_REASON } from '../../shared/states.js'
import { copyIssueOf } from '../../shared/product-copy.js'
import { BLOCKED_COPY_REASONS, blockedSignalOf, engineNoteOf } from './blocked.js'

const root = fileURLToPath(new URL('.', import.meta.url))
const walk = dir => readdirSync(dir).flatMap(name => {
  const path = join(dir, name)
  return statSync(path).isDirectory() ? walk(path) : [path]
})

const room = {
  members: [{ id: 'worker', name: '执行官' }],
  blocked: { stage: 0, reason: BLOCKED_REASON.timeout, workers: ['worker'] },
}

test('every stopped reason has exactly one sentence, and the vocabulary has no dead entries', () => {
  assert.deepEqual([...BLOCKED_COPY_REASONS].sort(), Object.values(BLOCKED_REASON).sort())
  assert.equal(blockedSignalOf(room).label, '执行官超时了')
  assert.equal(blockedSignalOf({ ...room, blocked: { stage: 0, reason: BLOCKED_REASON.boundary } }).label, '这一步改到了不该改的文件')
  assert.equal(blockedSignalOf({ ...room, blocked: { stage: 0, reason: BLOCKED_REASON.plan } }).label, '规划师还没给出方案')
  // 读别人的副本不是等人的停：平台停的是那一位成员。
  assert.equal(blockedSignalOf({ ...room, blocked: { stage: 0, reason: BLOCKED_REASON['read-boundary'] } }), null)
  // 没登记的理由不冒充“超时”。
  assert.equal(blockedSignalOf({ ...room, blocked: { stage: 0, reason: 'old-thing' } }).label, '这一步停住了')
  assert.equal(blockedSignalOf({ ...room, blocked: undefined }), null)
})

test('a stopped step explains itself in plain words, not about the acceptance machine', () => {
  for (const reason of BLOCKED_COPY_REASONS) {
    const signal = blockedSignalOf({ ...room, blocked: { stage: 0, reason, workers: ['worker'] } })
    if (signal === null) continue
    assert.equal(copyIssueOf(signal.label), null, signal.label)
    assert.equal(copyIssueOf(signal.detail), null, signal.detail)
  }
  const unknown = blockedSignalOf({ ...room, blocked: { stage: 0, reason: 'old-thing' } })
  assert.equal(copyIssueOf(unknown.detail), null, unknown.detail)
})

test('every place that stops a stage uses a reason from the same vocabulary', () => {
  const written = new Set()
  for (const file of walk(root)) {
    if (!file.endsWith('.js') || file.endsWith('.test.js')) continue
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/(?:blocked = \{|blockedOf\(\{)[\s\S]{0,240}?reason: '([a-z-]+)'/g)) {
      written.add(match[1])
    }
  }
  assert.ok(written.size > 0, '至少要找到一个写 blocked 的地方')
  for (const reason of written) {
    assert.equal(
      Object.values(BLOCKED_REASON).includes(reason),
      true,
      `写的停因 ${reason} 没在 BLOCKED_REASON 里`,
    )
  }
})

test('the same stop reason gives the engine an executable next step', () => {
  const people = {
    members: [
      { id: 'worker', name: '执行官' },
      { id: 'other', name: '另一位' },
    ],
  }
  const boundary = engineNoteOf({
    blocked: {
      stage: 0,
      reason: BLOCKED_REASON.boundary,
      source: 'turn',
      memberId: 'worker',
      files: ['tools/check.mjs'],
    },
    room: people,
    memberId: 'worker',
  })
  assert.match(boundary, /tools\/check\.mjs/)
  assert.match(boundary, /request_scope/)
  // 交回时的退回、或者不是这位成员的事，都不给这一句。
  assert.equal(engineNoteOf({
    blocked: { reason: BLOCKED_REASON.boundary, source: 'result', files: ['a'] },
    room: people,
    memberId: 'worker',
  }), '')
  assert.equal(engineNoteOf({
    blocked: { reason: BLOCKED_REASON.boundary, source: 'turn', memberId: 'other', files: ['a'] },
    room: people,
    memberId: 'worker',
  }), '')

  const read = engineNoteOf({
    blocked: { reason: BLOCKED_REASON['read-boundary'], members: ['worker'] },
    room: people,
    memberId: 'worker',
  })
  assert.match(read, /只看自己的副本/)
  assert.match(read, /执行官/)
  assert.equal(engineNoteOf({
    blocked: { reason: BLOCKED_REASON['read-boundary'], members: ['other'] },
    room: people,
    memberId: 'worker',
  }), '')

  assert.match(engineNoteOf({
    blocked: { reason: BLOCKED_REASON.timeout, workers: ['worker'] },
    room: people,
    memberId: 'worker',
  }), /拆小/)
  // 没有可执行下一步的停因不写。
  assert.equal(engineNoteOf({
    blocked: { reason: BLOCKED_REASON['check-stuck'] },
    room: people,
    memberId: 'worker',
  }), '')
  assert.equal(engineNoteOf({ blocked: undefined }), '')
})

test('every stop reason is explicitly classified for the engine side', () => {
  // 给引擎的备注是“下一步能改做法”的停因；不写的那些是人的决定或平台内部事。
  // 新增停因必须在这里选一边——否则“都包含了吗”只能靠自觉。
  const engineReasons = ['boundary', 'read-boundary', 'timeout', 'proof-weak'].sort()
  const silentReasons = ['plan', 'setup', 'review-start', 'check-stuck', 'rework-budget', 'contract-budget', 'completion', 'unfixed', 'delivery', 'proof-supplement', 'facts'].sort()
  assert.deepEqual(
    [...engineReasons, ...silentReasons].sort(),
    [...BLOCKED_COPY_REASONS].sort(),
  )
  const people = { members: [{ id: 'worker', name: '执行官' }] }
  const written = BLOCKED_COPY_REASONS.filter(reason => engineNoteOf({
    blocked: {
      reason,
      source: 'turn',
      memberId: 'worker',
      workers: ['worker'],
      members: ['worker'],
      files: ['a'],
    },
    room: people,
    memberId: 'worker',
  }) !== '')
  assert.deepEqual(written.sort(), engineReasons)
})
