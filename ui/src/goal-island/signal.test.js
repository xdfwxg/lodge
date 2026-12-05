import assert from 'node:assert/strict'
import test from 'node:test'
import { baselineSeen, decisionOf, milestoneOf } from './signal.js'

const room = over => ({
  id: 'room-1',
  roomType: 'studio',
  state: 'active',
  stages: [
    { title: '目标对齐', kind: 'decision', state: 'passed' },
    { title: '写欢迎语', kind: 'deliverable', state: 'active' },
    { title: '验收与结论', kind: 'decision', state: 'pending' },
  ],
  messages: [],
  delivery: null,
  ...over,
})

const message = (id, kind, meta = {}, text = '') => ({ id, kind, meta, text, seq: Number(id) || 0 })

test('a human decision becomes a sticky signal that opens the panel', () => {
  const event = decisionOf(room({ needsYou: { kind: 'decision', stage: 1, label: '先做哪一版' } }))
  assert.equal(event.key, 'decision:decision:1')
  assert.equal(event.kind, 'decision')
  assert.equal(event.tone, 'waiting')
  assert.equal(event.title, '第 1 步「写欢迎语」有一处要你拍板')
  assert.equal(event.action, 'open')
  assert.match(event.detail, /写欢迎语/)
})

test('more waiting items put a count on the same signal line', () => {
  const event = decisionOf(room({
    needsYou: { kind: 'decision', stage: 1, label: '先做哪一版' },
    attention: [
      { kind: 'decision', stage: 1, label: '先做哪一版' },
      { kind: 'decision', roomId: 'child-1', roomName: '写欢迎语', stage: 0, label: '待确认' },
    ],
  }))
  assert.match(event.title, /还有 1 件$/)
})

test('a subroom decision says whose it is', () => {
  const event = decisionOf(room({
    needsYou: { kind: 'decision', roomId: 'child-1', roomName: '写欢迎语', stage: 0, label: '待确认' },
    attention: [{ kind: 'decision', roomId: 'child-1', roomName: '写欢迎语', stage: 0, label: '待确认' }],
  }))
  assert.match(event.title, /写欢迎语/)
  assert.doesNotMatch(event.title, /还有/)
})

test('a rejected step reads as one plain sentence', () => {
  const event = decisionOf(room({
    needsYou: { kind: 'rework', stage: 1, label: '' },
  }))
  assert.equal(event.kind, 'decision')
  assert.equal(event.tone, 'paused')
  assert.equal(event.title, '第 1 步「写欢迎语」被验收退回了')
})

test('a review timeout puts the fix on the signal', () => {
  const event = decisionOf(room({
    needsYou: { kind: 'review-timeout', stage: 1, label: '验收员的复核没按时回来' },
  }))
  assert.equal(event.stage, 1)
  assert.equal(event.needs, 'review-timeout')
})

test('ambient states do not become decisions', () => {
  assert.equal(decisionOf(room({ needsYou: { kind: 'review', stage: 1, label: '验收员在看', actionable: false } })), null)
  assert.equal(decisionOf(room({ needsYou: { kind: 'signoff', stage: 1, label: '', actionable: false } })), null)
  assert.equal(decisionOf(room({ needsYou: { kind: 'idle', stage: 1, label: '可继续' } })), null)
})

test('the first snapshot only builds a baseline', () => {
  const first = room({ messages: [message('1', 'verdict', { pass: false, stage: 1 }, 'REJECT')] })
  const { event, seen } = milestoneOf(null, first, new Set())
  assert.equal(event, null)
  assert.ok(seen.has('msg:1'))
  assert.ok(seen.has('stage:0:passed'))
})

test('a new stage conclusion peeks once and never replays', () => {
  const previous = room({ messages: [message('1', 'evidence', { kind: 'command', exit: 0 })] })
  const next = room({
    messages: [
      ...previous.messages,
      message('2', 'stage_conclusion', { stage: 1, title: '写欢迎语', next: '验收与结论' }),
    ],
  })
  const { event, seen } = milestoneOf(previous, next, baselineSeen(previous))
  assert.equal(event.kind, 'milestone')
  assert.equal(event.title, '第 1 步「写欢迎语」通过')
  assert.equal(event.detail, '下一步：验收与结论')
  assert.equal(milestoneOf(next, next, seen).event, null)
})

test('a failure outranks a passing stage in the same snapshot', () => {
  const previous = room()
  const next = room({
    messages: [
      message('1', 'stage_conclusion', { stage: 1, title: '写欢迎语', next: null }),
      message('2', 'verdict', { pass: false, stage: 1 }, 'REJECT：没有写进文件'),
    ],
  })
  const { event } = milestoneOf(previous, next, baselineSeen(previous))
  assert.equal(event.title, '第 1 步「写欢迎语」退回')
  assert.equal(event.tone, 'paused')
})

test('a conclusion leaves completion to the result card', () => {
  const previous = room()
  const next = room({
    messages: [
      message('1', 'stage_conclusion', { stage: 1, title: '写欢迎语', next: null }),
      message('2', 'conclusion', { stages: 3, commands: [] }, '已交付：欢迎语落地'),
    ],
  })
  const { event } = milestoneOf(previous, next, baselineSeen(previous))
  assert.notEqual(event?.title, '已完成')
})

test('a new delivery leaves the announcement to the result card', () => {
  const previous = room()
  const next = room({ delivery: { commit: null } })
  const { event } = milestoneOf(previous, next, baselineSeen(previous))
  assert.equal(event, null)
})

test('a passed stage is a fallback when no message arrived', () => {
  const previous = room()
  const next = room({
    stages: [
      { title: '目标对齐', kind: 'decision', state: 'passed' },
      { title: '写欢迎语', kind: 'deliverable', state: 'passed' },
      { title: '验收与结论', kind: 'decision', state: 'pending' },
    ],
  })
  const { event } = milestoneOf(previous, next, baselineSeen(previous))
  assert.equal(event.title, '第 1 步「写欢迎语」通过')
  assert.equal(event.detail, '下一步：验收与结论')
})

test('reconnect and streaming patches do not replay events', () => {
  const previous = room({ messages: [message('1', 'verdict', { pass: true, stage: 1 }, 'PASS')] })
  const seen = baselineSeen(previous)
  const patched = room({ messages: [{ ...previous.messages[0], text: 'PASS，补一句说明' }] })
  assert.equal(milestoneOf(previous, patched, seen).event, null)
})

test('a child result and a verdict each have their own signal', () => {
  const previous = room()
  const child = room({
    messages: [message('1', 'child_result', { childName: '发布检查' }, '子房间交回三条结论')],
  })
  assert.equal(milestoneOf(previous, child, baselineSeen(previous)).event.title, '子房间「发布检查」交回结果')

  const reviewed = room({
    messages: [message('2', 'verdict', { pass: true, stage: 1 }, '通过：结果对上了目标')],
  })
  const { event } = milestoneOf(previous, reviewed, baselineSeen(previous))
  assert.equal(event.title, '第 1 步「写欢迎语」通过')
  assert.equal(event.detail, '通过：结果对上了目标')
})

test('result evidence waits for the verdict instead of peeking twice', () => {
  const previous = room()
  const next = room({
    messages: [message('1', 'evidence', { kind: 'result', stage: 1 }, '结果已交回')],
  })
  assert.equal(milestoneOf(previous, next, baselineSeen(previous)).event, null)
})
