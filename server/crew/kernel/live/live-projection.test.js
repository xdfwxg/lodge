import assert from 'node:assert/strict'
import test from 'node:test'
import { createMessageProjector, matchEcho } from './projection.js'
import { dropStaleStreams, dropTurnPreambles } from '../../rooms/chat/projection.js'

const projector = createMessageProjector({
  store: { readRoom: () => ({ members: [{ id: 'executor', name: '执行官', body: { kind: 'base', ref: 'bot-1', name: '执行官' } }], hiddenBaseMessages: [] }) },
})

test('base digests never become a member chat message', () => {
  assert.equal(projector.toStored('room-1', { id: 'd1', kind: 'digest', role: 'bot', text: '[digest]' }), null)
})

test('base notices stay system lines, not fake chat', () => {
  const stored = projector.toStored('room-1', { id: 'n1', kind: 'notice', role: 'bot', text: 'Paused: no new work.' })
  assert.equal(stored.kind, 'system')
  assert.match(stored.text, /Paused/)
})

test('a denial stays a system line and keeps what was blocked and the turn', () => {
  const stored = projector.toStored('room-1', {
    id: 'd1',
    kind: 'notice',
    role: 'agent',
    text: '被运行限制挡住：试过读 /Users/x/.ssh/id_ed25519',
    turnId: 'turn-9',
    meta: { kind: 'denial', operation: 'file-read-data', target: '/Users/x/.ssh/id_ed25519' },
  })
  assert.equal(stored.kind, 'system')
  // 基座交的是事实；房间里的措辞来自 shared/denial-copy.js，一处定义。
  assert.equal(stored.text, '被运行限制挡住：试过读 /Users/x/.ssh/id_ed25519')
  assert.equal(stored.turnId, 'turn-9')
  assert.equal(stored.meta.kind, 'denial')
  assert.equal(stored.meta.operation, 'file-read-data')
  assert.equal(stored.meta.target, '/Users/x/.ssh/id_ed25519')
})

test('empty trailing base messages never become empty chat bubbles', () => {
  assert.equal(projector.toStored('room-1', { id: 'm2', kind: 'text', role: 'bot', authorRef: 'bot-1', text: '' }), null)
  assert.equal(projector.toStored('room-1', { id: 'm3', kind: 'text', role: 'bot', authorRef: 'bot-1', text: '  ' }), null)
})

test('internal orchestration prompts never become user chat', () => {
  assert.equal(projector.toStored('room-1', {
    id: 'p1',
    kind: 'text',
    role: 'user',
    text: '@规划师 阶段 2 已确认。\n[[lodge-internal]]',
  }), null)
})

test('an echo matches its queued base message once', () => {
  const now = Date.now()
  const echo = { id: 'e1', authorId: 'you', text: '你好', ts: now, meta: { echo: true } }
  assert.equal(matchEcho([echo], '你好', now + 500), echo)
  assert.equal(matchEcho([{ ...echo, meta: { echo: true, baseId: 'b1' } }], '你好', now), undefined)
  assert.equal(matchEcho([echo], '你好', now + 200_000), undefined)
  assert.equal(matchEcho([echo], '别的', now), undefined)
})

test('a question card stays answerable instead of becoming a system line', () => {
  const stored = projector.toStored('room-1', {
    id: 'q1',
    kind: 'question',
    role: 'bot',
    authorRef: 'bot-1',
    text: '选哪个方案？',
    card: { requestId: 'ask-1', requestType: 'question', options: ['A', 'B'] },
  })
  assert.equal(stored.kind, 'question')
  assert.equal(stored.authorId, 'executor')
  assert.deepEqual(stored.meta.card.options, ['A', 'B'])
})

test('the chat host never becomes a member bubble in a multi-person room', () => {
  const chatProjector = createMessageProjector({
    store: {
      readRoom: () => ({
        roomType: 'chat',
        members: [{ id: 'a', name: '甲', body: { kind: 'base', ref: 'bot-a' } }],
        chatHost: { memberRef: 'host-bot' },
        hiddenBaseMessages: [],
      }),
    },
  })
  assert.equal(chatProjector.toStored('room-1', {
    id: 'h1',
    kind: 'text',
    role: 'bot',
    authorRef: 'host-bot',
    text: '{"cast":[{"id":"a","focus":"成本"}]}',
  }), null)
  assert.equal(chatProjector.toStored('room-1', {
    id: 'a1',
    kind: 'text',
    role: 'bot',
    authorRef: 'bot-a',
    text: '我来说一句。',
  }).authorId, 'a')
})

test('a conclusion review reply never becomes a chat speech', () => {
  const reviewProjector = createMessageProjector({
    store: {
      readRoom: () => ({
        roomType: 'chat',
        members: [
          { id: 'worker-2', name: '小林', body: { kind: 'base', ref: 'bot-reviewer' } },
          { id: 'worker', name: '老周', body: { kind: 'base', ref: 'bot-host' } },
        ],
        chat: { reviewing: 'worker-2', hiddenTurns: [] },
        hiddenBaseMessages: [],
      }),
    },
  })
  // 复核窗口内，复核人的回答不是发言。
  assert.equal(reviewProjector.toStored('room-1', {
    id: 'r1', kind: 'text', role: 'agent', authorRef: 'bot-reviewer', text: 'PASS\n没有超出讨论记录。', turnId: 'turn-r',
  }), null)
  // 其他人照常说话，窗口不会波及别人。
  assert.equal(reviewProjector.toStored('room-1', {
    id: 'r2', kind: 'text', role: 'agent', authorRef: 'bot-host', text: '我来说一句。', turnId: 'turn-x',
  }).authorId, 'worker')
})

test('a reviewed turn stays out even after the review window closes', () => {
  const reviewedProjector = createMessageProjector({
    store: {
      readRoom: () => ({
        roomType: 'chat',
        members: [{ id: 'worker-2', name: '小林', body: { kind: 'base', ref: 'bot-reviewer' } }],
        chat: { reviewing: null, hiddenTurns: ['turn-r'] },
        hiddenBaseMessages: [],
      }),
    },
  })
  assert.equal(reviewedProjector.toStored('room-1', {
    id: 'r1', kind: 'text', role: 'agent', authorRef: 'bot-reviewer', text: 'PASS', turnId: 'turn-r',
  }), null)
  // 同一成员的下一次回答有新的回合 id，仍然能进时间线。
  assert.equal(reviewedProjector.toStored('room-1', {
    id: 'r2', kind: 'text', role: 'agent', authorRef: 'bot-reviewer', text: '我的看法。', turnId: 'turn-s',
  }).text, '我的看法。')
})

test('an unmatched author borrows the member lane, never a fake role name', () => {
  const laneProjector = createMessageProjector({
    store: {
      readRoom: () => ({
        members: [{ id: 'worker', name: '执行官', body: { kind: 'base', ref: 'bot-w', name: '执行官' } }],
        hiddenBaseMessages: [],
      }),
    },
  })
  const chat = { id: 'x1', kind: 'text', role: 'bot', authorRef: 'sandbox-audit', text: 'file-read-metadata /tmp' }
  // 群线程认不出是谁时宁可丢掉，也不能编一个房间成员里不存在的 executor。
  assert.equal(laneProjector.toStored('room-1', chat), null)
  assert.equal(laneProjector.toStored('room-1', chat, 'worker').authorId, 'worker')
  const activity = { id: 'a1', kind: 'activity', role: 'bot', authorRef: 'sandbox-audit', text: 'bash' }
  assert.equal(laneProjector.toStored('room-1', activity), null)
  assert.equal(laneProjector.toStored('room-1', activity, 'worker').authorId, 'worker')
})

test('member messages keep their member author', () => {
  const stored = projector.toStored('room-1', { id: 'm1', kind: 'text', role: 'bot', authorRef: 'bot-1', text: '在' })
  assert.equal(stored.kind, 'chat')
  assert.equal(stored.authorId, 'executor')
})

test('a member text keeps its turn identity so the room can keep only the ending', () => {
  const stored = projector.toStored('room-1', {
    id: 'm1', kind: 'text', role: 'agent', authorRef: 'bot-1', text: '我先看下。', turnId: 'turn-1', turnFinal: false,
  })
  assert.deepEqual(stored.meta, { turnId: 'turn-1', turnFinal: false })
  const final = projector.toStored('room-1', {
    id: 'm2', kind: 'text', role: 'agent', authorRef: 'bot-1', text: '结论是…', turnId: 'turn-1', turnFinal: true,
  })
  assert.deepEqual(final.meta, { turnId: 'turn-1', turnFinal: true })
  // runtime 没标收尾：只留回合身份，不把这条当成过场。
  const unmarked = projector.toStored('room-1', {
    id: 'm3', kind: 'text', role: 'agent', authorRef: 'bot-1', text: '一句完整发言。', turnId: 'turn-2',
  })
  assert.deepEqual(unmarked.meta, { turnId: 'turn-2' })
})

test('one answer split into a preamble and a body shows only the body', () => {
  const messages = [
    { id: 'm1', authorId: 'worker-2', ts: 100, kind: 'chat', text: '我先看下实际代码和测试，再判断。', meta: { turnId: 'turn-1' } },
    { id: 'm2', authorId: 'worker-2', ts: 104, kind: 'chat', text: '接住上一位——测试写得挺齐全。', meta: { turnId: 'turn-1', turnFinal: true } },
    { id: 'm3', authorId: 'worker', ts: 110, kind: 'chat', text: '我同意。', meta: { turnId: 'turn-2' } },
  ]
  assert.deepEqual(dropTurnPreambles(messages).map(message => message.id), ['m2', 'm3'])
})

test('a turn that only got its first line keeps that line', () => {
  const messages = [
    { id: 'm1', authorId: 'worker-2', ts: 100, kind: 'chat', text: '我先看下。', meta: { turnId: 'turn-1' } },
  ]
  assert.deepEqual(dropTurnPreambles(messages).map(message => message.id), ['m1'])
})

test('messages without a turn id are never folded together', () => {
  const messages = [
    { id: 'a', authorId: 'worker', ts: 5, kind: 'chat', text: '甲', meta: { final: true, turnId: '' } },
    { id: 'b', authorId: 'worker', ts: 9, kind: 'chat', text: '乙', meta: { final: true, turnId: '' } },
  ]
  assert.deepEqual(dropTurnPreambles(messages).map(message => message.id), ['a', 'b'])
})

test('two members saying the same words in different turns both stay', () => {
  const messages = [
    { id: 'm1', authorId: 'worker', ts: 100, kind: 'chat', text: '同意。', meta: { turnId: 'turn-1' } },
    { id: 'm2', authorId: 'worker-2', ts: 101, kind: 'chat', text: '同意。', meta: { turnId: 'turn-2' } },
  ]
  assert.deepEqual(dropTurnPreambles(messages).map(message => message.id), ['m1', 'm2'])
})

test('stale stream placeholders give way to the final message', () => {
  const messages = [
    { id: 'stream:room-1:worker', authorId: 'worker', ts: 5, kind: 'chat', text: '甲' },
    { id: 'b1', authorId: 'worker', ts: 5, kind: 'chat', text: '甲' },
    { id: 'stream:room-1:worker-2', authorId: 'worker-2', ts: 6, kind: 'chat', text: '乙', meta: { final: true } },
  ]
  assert.deepEqual(dropStaleStreams(messages).map(message => message.id), ['b1', 'stream:room-1:worker-2'])
})

test('two identical final streams in the same moment keep only the first', () => {
  const messages = [
    { id: 'stream:room-1:worker:a', authorId: 'worker', ts: 5, kind: 'chat', text: '甲', meta: { final: true } },
    { id: 'stream:room-1:worker:b', authorId: 'worker', ts: 105, kind: 'chat', text: '甲', meta: { final: true } },
    { id: 'stream:room-1:worker:c', authorId: 'worker', ts: 20_000, kind: 'chat', text: '甲', meta: { final: true } },
  ]
  assert.deepEqual(dropStaleStreams(messages).map(message => message.id), [
    'stream:room-1:worker:a',
    'stream:room-1:worker:c',
  ])
})

test('a shorter final stream gives way to the complete copy', () => {
  const messages = [
    { id: 'stream:room-1:worker:a', authorId: 'worker', ts: 5, kind: 'chat', text: '前半句', meta: { final: true } },
    { id: 'stream:room-1:worker:b', authorId: 'worker', ts: 70, kind: 'chat', text: '前半句，后半句', meta: { final: true } },
  ]
  assert.deepEqual(dropStaleStreams(messages).map(message => message.id), ['stream:room-1:worker:b'])
})

test('line breaks do not hide a duplicate stream', () => {
  const messages = [
    { id: 'stream:room-1:worker:a', authorId: 'worker', ts: 5, kind: 'chat', text: '前半句。\n\n后半句。', meta: { final: true } },
    { id: 'stream:room-1:worker:b', authorId: 'worker', ts: 70, kind: 'chat', text: '前半句。 后半句。', meta: { final: true } },
  ]
  assert.deepEqual(dropStaleStreams(messages).map(message => message.id), ['stream:room-1:worker:a'])
})

test('a stale final stream is never shown', () => {
  const messages = [
    { id: 'stream:room-1:worker:a', authorId: 'worker', ts: 5, kind: 'chat', text: '甲', meta: { final: true, stale: true } },
  ]
  assert.deepEqual(dropStaleStreams(messages), [])
})

test('bare base names in prose become member names', () => {
  const room = {
    members: [{ id: 'worker', name: '甲', body: { kind: 'base', ref: 'Worker6459f3', name: 'Worker6459f3' } }],
  }
  const chatProjector = createMessageProjector({ store: { readRoom: () => room } })
  const stored = chatProjector.toStored('room-1', {
    id: 'm2',
    kind: 'text',
    role: 'bot',
    authorRef: 'Worker6459f3',
    text: 'Worker6459f3 同意，另一个人不同意。',
  })
  assert.equal(stored.text, '甲 同意，另一个人不同意。')
})

test('one tool call is one timeline row: the start and its receipt share an id', () => {
  const base = {
    kind: 'activity',
    role: 'bot',
    authorRef: 'bot-1',
    text: 'bash',
    turnId: 'turn-1',
    tool: { itemId: 'call_1', name: 'bash', step: { activity: 'command', target: 'npm test', detail: 'npm test' } },
    at: 1000,
  }
  const started = projector.toStored('room-1', { ...base, id: 'a1' })
  assert.equal(started.id, 'a1')
  assert.equal('ok' in started.meta, false, '还在跑时不写 ok')
  const ended = projector.toStored('room-1', { ...base, id: 'a2', ok: false, at: 2000, tool: { ...base.tool, output: 'boom' } })
  // 后到的回执覆盖同一条，不把一次 bash 记成两条。
  assert.equal(ended.id, 'a1')
  assert.equal(ended.meta.ok, false)
  assert.equal(ended.meta.itemId, 'call_1')
  assert.equal(ended.meta.turnId, 'turn-1')
})

test('tool activity keeps what it is doing for the room status', () => {
  const stored = projector.toStored('room-1', {
    id: 'a1',
    kind: 'activity',
    role: 'bot',
    authorRef: 'bot-1',
    text: 'Bash',
    tool: { name: 'Bash', step: { activity: 'command', target: 'pip', detail: 'python3 -m pip install opencv-python-headless' } },
    ok: true,
    at: Date.now(),
  })
  assert.equal(stored.kind, 'activity')
  assert.equal(stored.meta.action, 'exec')
  assert.equal(stored.meta.target, 'pip')
  assert.match(stored.meta.detail, /opencv/)
})

test('a fuse stop is rendered from the facts the base reports', () => {
  const stored = projector.toStored('room-1', {
    id: 's1',
    kind: 'stopped',
    role: 'agent',
    text: '',
    limit: {
      kind: 'memory',
      limitMb: 2048,
      measuredBytes: 3_221_225_472,
      processes: 41,
      groups: [{ name: 'node', count: 30, bytes: 1_610_612_736 }],
    },
  })
  assert.equal(stored.kind, 'system')
  assert.match(stored.text, /内存上限（2048 MB）/)
  assert.match(stored.text, /占得最多：node ×30 1\.5 GB/)
})
