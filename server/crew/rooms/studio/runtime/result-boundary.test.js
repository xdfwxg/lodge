import assert from 'node:assert/strict'
import test from 'node:test'
import { enforceWriteBoundary } from './result.js'

const room = (over = {}) => ({
  orchestration: 'parallel',
  members: [{ id: 'a', role: 'worker' }],
  worktrees: { a: '/tmp/work-a' },
  stages: [{ title: '实现', packages: [{ files: ['own.txt'], clauseIds: ['c1'] }], assignees: ['a'] }],
  ...over,
})

const storeOf = () => {
  const messages = []
  return { messages, appendMessage: (_roomId, message) => { messages.push(message); return message } }
}

const providerOf = ({ files, status = '', vcs = 'git' }) => {
  const calls = { reverted: null }
  return {
    calls,
    capabilities: () => ({ vcs }),
    changes: async () => ({ files, status, diff: '' }),
    revertPaths: ({ files: outside }) => {
      calls.reverted = outside
      return { reverted: outside, failed: [] }
    },
  }
}

test('a parallel turn that writes outside its package is reverted before the candidate is committed', async () => {
  const store = storeOf()
  const provider = providerOf({ files: ['own.txt', 'someone-else.txt'], status: '?? own.txt\n?? someone-else.txt' })
  const result = await enforceWriteBoundary({
    store,
    roomId: 'room-1',
    room: room(),
    stage: room().stages[0],
    stageIndex: 0,
    memberId: 'a',
    repoPath: '/tmp/work-a',
    provider,
  })
  assert.deepEqual(result, { files: ['someone-else.txt'], reverted: ['someone-else.txt'] })
  assert.deepEqual(provider.calls.reverted, ['someone-else.txt'])
  assert.match(store.messages.at(-1).text, /已退回/)
})

test('a proof helper outside the package is reverted like any other extra file', async () => {
  const store = storeOf()
  const provider = providerOf({ files: ['own.txt', 'tools/prove.mjs'], status: '?? own.txt\n?? tools/prove.mjs' })
  const result = await enforceWriteBoundary({
    store,
    roomId: 'room-1',
    room: room(),
    stage: room().stages[0],
    stageIndex: 0,
    memberId: 'a',
    repoPath: '/tmp/work-a',
    provider,
  })
  assert.deepEqual(result, { files: ['tools/prove.mjs'], reverted: ['tools/prove.mjs'] })
})

test('a workspace without git cannot revert, so the boundary stays out of the way', async () => {
  const store = storeOf()
  const provider = providerOf({ files: [], vcs: 'plain' })
  const result = await enforceWriteBoundary({
    store,
    roomId: 'room-1',
    room: room({ stageBaseManifests: {} }),
    stage: room().stages[0],
    stageIndex: 0,
    memberId: 'a',
    repoPath: '/tmp/work-a',
    provider,
  })
  assert.equal(result, null)
})
