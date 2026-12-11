import assert from 'node:assert/strict'
import test from 'node:test'
import { refreshVerifierCopy } from './review.js'
import { refreshMemberCopyAt } from './member-copy.js'

const storeOf = ({ room, messages = [] }) => ({
  readRoom: () => room,
  readMessages: () => messages,
})

test('every verifier turn starts from the review candidate, not the last turn’s edits', () => {
  // 验收员上一回合可能用 sed 改过副本；下一回合必须先回到候选提交，否则它会把
  // 自己留下的改动当成交付来判（真房：bird-polish 就这样退回了一版干净的候选）。
  const calls = []
  const room = {
    id: 'room-1',
    worktrees: { verifier: '/tmp/verifier-copy' },
    branch: 'crew/room-1/worker',
    primaryBranch: 'main',
  }
  const store = storeOf({
    room,
    messages: [{ id: 'e1', kind: 'evidence', meta: { kind: 'result', candidate: 'candidate-sha' } }],
  })
  const workspace = {
    probeWorktree: () => 'ok',
    refreshReviewCopy: args => calls.push(args),
  }
  assert.equal(refreshVerifierCopy({
    store,
    roomId: 'room-1',
    verifier: 'verifier',
    evidenceId: 'e1',
    workspace,
  }), true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, '/tmp/verifier-copy')
  assert.equal(calls[0].branch, 'candidate-sha')
})

test('without a candidate commit the copy resets to the review branch', () => {
  const calls = []
  const room = {
    id: 'room-1',
    worktrees: { verifier: '/tmp/verifier-copy' },
    branch: '',
    primaryBranch: 'main',
  }
  const store = storeOf({
    room,
    messages: [{ id: 'e1', kind: 'evidence', meta: { kind: 'result' } }],
  })
  const workspace = {
    probeWorktree: () => 'ok',
    refreshReviewCopy: args => calls.push(args),
  }
  refreshVerifierCopy({ store, roomId: 'room-1', verifier: 'verifier', evidenceId: 'e1', workspace })
  assert.equal(calls[0].branch, 'main')
})

test('a room without a verifier copy does not try to refresh one', () => {
  const calls = []
  const store = storeOf({ room: { id: 'room-1', worktrees: {} }, messages: [] })
  const workspace = { refreshReviewCopy: args => calls.push(args) }
  assert.equal(refreshVerifierCopy({
    store,
    roomId: 'room-1',
    verifier: 'verifier',
    evidenceId: 'e1',
    workspace,
  }), false)
  assert.equal(calls.length, 0)
})

test('a planner decision copy resets to the reviewed candidate too', () => {
  const calls = []
  const room = {
    id: 'room-1',
    worktrees: { planner: '/tmp/planner-copy' },
    branch: 'crew/room-1/worker',
    primaryBranch: 'main',
  }
  const store = storeOf({
    room,
    messages: [{ id: 'e1', kind: 'evidence', meta: { kind: 'result', candidate: 'candidate-sha' } }],
  })
  const workspace = {
    probeWorktree: () => 'ok',
    refreshReviewCopy: args => calls.push(args),
  }
  assert.equal(refreshMemberCopyAt({
    store,
    roomId: 'room-1',
    memberId: 'planner',
    evidenceId: 'e1',
    workspace,
  }), true)
  assert.equal(calls[0].path, '/tmp/planner-copy')
  assert.equal(calls[0].branch, 'candidate-sha')
})
