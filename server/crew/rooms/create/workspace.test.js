import assert from 'node:assert/strict'
import test from 'node:test'
import { prepareWorkspace } from './workspace.js'

test('a provider that cannot give every member a workspace is cleaned up', async () => {
  let cleaned = null
  const provider = {
    prepareRoom: () => ({
      root: '/tmp/room-abc',
      members: { worker: { path: '' } },
      ports: {},
    }),
    cleanupRoom: payload => { cleaned = payload },
  }
  await assert.rejects(
    prepareWorkspace({
      provider,
      sourceRepo: '/src',
      short: 'abc',
      roster: [{ id: 'worker', name: '执行官' }],
      workspacePort: { writeMemberEnv: () => {} },
    }),
    /工作文件夹没有为/,
  )
  assert.equal(cleaned?.source, '/src')
  assert.equal(cleaned?.workspaces?.root, '/tmp/room-abc')
})
