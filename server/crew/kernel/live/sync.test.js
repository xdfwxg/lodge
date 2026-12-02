import assert from 'node:assert/strict'
import test from 'node:test'
import { createMemberSync } from './sync.js'

test('a member subscription ignores streaming and error frames instead of reading message.kind', () => {
  let handler = null
  const entry = {
    roomId: 'room-1',
    syncing: new Set(),
    members: new Map([['m1', { roomRef: 'room-1', sessionRef: 'thread-1' }]]),
  }
  const sync = createMemberSync({
    store: { upsertMessage: () => {}, appendMessage: () => {} },
    engine: { subscribe: options => { handler = options.onEvent; return () => {} } },
    projector: { toStored: () => null },
  })
  sync.subscribeMember(entry, 'm1', { answerPermission: async () => {}, refresh: () => {} })
  assert.doesNotThrow(() => handler({ type: 'delta', sessionRef: 'thread-1', delta: '字' }))
  assert.doesNotThrow(() => handler({ type: 'error', kind: 'handler', error: 'boom' }))
  assert.doesNotThrow(() => handler({ type: 'message', message: undefined }))
})

test('a chat member without a turn tracker can still sync history', async () => {
  const entry = {
    roomId: 'room-chat',
    syncing: new Set(),
    members: new Map([['member-1', { sessionRef: 'thread-1' }]]),
  }
  const sync = createMemberSync({
    store: { upsertMessage: () => {}, appendMessage: () => {} },
    engine: {
      history: async () => ({
        messages: [{ id: 'm1', kind: 'turn', authorRef: 'member-1', turn: { reply: '我在。' } }],
      }),
    },
    projector: { toStored: () => null },
  })
  await sync.syncMember(entry, 'member-1')
  assert.equal(entry.syncing.has('member-1'), false)
})
