import assert from 'node:assert/strict'
import test from 'node:test'
import { falsifyCheck } from './falsify.js'

const room = {
  members: [{ id: 'v', name: '验收员', role: 'verifier', roleKind: 'verifier' }],
  stages: [{ title: '实现', behavior: 'change' }],
  worktrees: {},
}
const store = () => ({ readRoom: () => room })

test('a second VCS-state falsify is recorded without throwing', async () => {
  // 第一次已经催过；第二次仍只有看工作区状态的命令：照实记成“没验”，不能在这里炸掉。
  const result = await falsifyCheck({
    pending: { stage: 0, verifier: 'v', falsifyVcsNudged: true },
    judgment: { decision: 'pass', falsify: [{ command: 'git status --short' }] },
    room,
    memberId: 'v',
    store: store(),
    roomId: 'room-1',
    runCommand: async () => ({ status: 'passed' }),
  })
  assert.deepEqual(result.replace.falsifyRuns, [])
  assert.equal(result.replace.falsifyUnverified, true)
  assert.equal(result.replace.falsifyIgnored.length, 1)
})

test('the first VCS-state falsify is nudged once before it is recorded', async () => {
  const result = await falsifyCheck({
    pending: { stage: 0, verifier: 'v' },
    judgment: { decision: 'pass', falsify: [{ command: 'git diff' }] },
    room,
    memberId: 'v',
    store: store(),
    roomId: 'room-1',
    runCommand: async () => ({ status: 'passed' }),
  })
  assert.equal(result.flag, 'falsifyVcsNudged')
  assert.match(result.nudge, /git status\/diff\/log/)
})
