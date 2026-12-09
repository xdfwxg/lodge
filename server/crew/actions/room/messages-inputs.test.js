import assert from 'node:assert/strict'
import test from 'node:test'
import { createRoundActions } from './round.js'

const name = '0b1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d.png'
const attachment = {
  kind: 'image',
  name,
  path: `/base/attachments/${name}`,
  mime: 'image/png',
  bytes: 1200,
}

test('a live image message reaches the room with the materialized path and input id', async () => {
  let current = {
    id: 'room-1',
    roomType: 'chat',
    state: 'active',
    live: true,
    chatRoom: { id: 'chat-1' },
    members: [],
  }
  const sent = []
  const materialized = []
  const actions = createRoundActions({
    store: {
      readRoom: () => current,
      updateRound: (_roomId, mutate) => {
        current.workRound ??= { id: current.id.replace('room-', 'round-') }
        mutate(current.workRound)
        return current
      },
    },
    live: {
      isAttached: () => true,
      busyReview: () => false,
      send: async (_roomId, text, options) => {
        sent.push({ text, options })
        return { messageId: 'm1' }
      },
    },
    emit: () => {},
    readRoom: () => current,
    readMessages: () => [],
    appendMessage: () => null,
    updateRound: (_roomId, mutate) => {
      current.workRound ??= { id: 'round-1' }
      mutate(current.workRound)
      return current
    },
    attachments: {
      materializeInputs: async input => {
        materialized.push(input)
        return {
          inputId: input.inputId,
          files: [{ name, path: `/inputs/${input.inputId}/${name}`, mime: 'image/png', sha256: 'a'.repeat(64) }],
        }
      },
    },
    messageHandlers: {},
  })

  const result = await actions.messages({
    roomId: 'room-1',
    room: current,
    readBody: async () => ({ text: '修一下这张图', attachments: [attachment] }),
  })

  assert.equal(result.ok, true)
  assert.equal(materialized.length, 1)
  assert.equal(materialized[0].files[0].name, name)
  assert.match(sent[0].text, /<attached-image path="\/inputs\/[^"]+\/0b1f/)
  assert.deepEqual(sent[0].options.inputs.groups, [materialized[0].inputId])
  assert.deepEqual(current.workRound.inputs.groups, [materialized[0].inputId])
})

test('an attachment sent while the room is not live is materialized for the later history', async () => {
  let current = {
    id: 'room-2',
    roomType: 'chat',
    state: 'active',
    live: false,
    chatRoom: { id: 'chat-2' },
    members: [],
    stages: [],
    openQuestion: null,
  }
  const appended = []
  const actions = createRoundActions({
    store: {
      readRoom: () => current,
      updateRound: (_roomId, mutate) => {
        current.workRound ??= { id: current.id.replace('room-', 'round-') }
        mutate(current.workRound)
        return current
      },
    },
    live: {},
    emit: () => {},
    readRoom: () => current,
    readMessages: () => [],
    appendMessage: (_roomId, message) => {
      appended.push(message)
      return message
    },
    updateRound: (_roomId, mutate) => {
      current.workRound ??= { id: 'round-2' }
      mutate(current.workRound)
      return current
    },
    attachments: {
      materializeInputs: async input => ({
        inputId: input.inputId,
        files: [{ name, path: `/inputs/${input.inputId}/${name}`, mime: 'image/png', sha256: 'a'.repeat(64) }],
      }),
    },
    messageHandlers: {},
  })

  const result = await actions.messages({
    roomId: 'room-2',
    room: current,
    readBody: async () => ({ text: '这张图先放着', attachments: [attachment] }),
  })

  assert.equal(result.ok, true)
  assert.match(appended[0].text, /<attached-image path="\/inputs\/[^"]+\/0b1f/)
  assert.deepEqual(appended[0].meta.attachments[0].name, name)
  assert.equal(current.workRound.inputs.groups.length, 1)
})
