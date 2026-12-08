import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { COPY_STATE, copyHealth, ensureCopyAt, restoreCopy } from './copies.js'

// 假 provider 只回答“现在是什么状态”，刷新和重建会改变这份状态。
const fakeWorkspace = ({ state = 'ok', refresh = null, repair = null } = {}) => {
  let current = state
  const seen = []
  const workspace = {
    probeWorktree: () => current,
    refreshReviewCopy: payload => {
      seen.push(['refresh', payload])
      if (typeof refresh === 'function') current = refresh(current, payload) ?? current
    },
  }
  if (repair !== null) {
    workspace.repairReviewCopy = payload => {
      seen.push(['repair', payload])
      const next = repair(current, payload)
      if (next !== undefined) current = next
      return current === 'ok'
    }
  }
  return { workspace, seen, state: () => current }
}

const room = { sourceRepo: '/repo', repoPath: '/repo/worker' }

test('探活优先问 provider，问不到才看目录在不在', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-copies-'))
  try {
    const probe = fakeWorkspace({ state: 'broken' })
    assert.equal(copyHealth({ workspace: probe.workspace, path: '/x' }), COPY_STATE.broken)
    assert.equal(copyHealth({ workspace: {}, path: dir }), COPY_STATE.ok)
    assert.equal(copyHealth({ workspace: {}, path: join(dir, 'nope') }), COPY_STATE.missing)
    assert.equal(copyHealth({ workspace: probe.workspace, path: '' }), COPY_STATE.skip)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('刷新完能用的副本报 ok，并带上这一拍', () => {
  const fake = fakeWorkspace({ state: 'ok' })
  const result = ensureCopyAt({ workspace: fake.workspace, room, path: '/copy', ref: 'candidate-1' })
  assert.deepEqual(result, { state: 'ok', repaired: false, recreated: false })
  assert.equal(fake.seen[0][1].branch, 'candidate-1')
  assert.equal(fake.seen[0][1].source, '/repo')
})

test('本来就坏、刷新后能用的副本记成修过', () => {
  const fake = fakeWorkspace({ state: 'broken', refresh: () => 'ok' })
  const result = ensureCopyAt({ workspace: fake.workspace, room, path: '/copy' })
  assert.equal(result.state, 'ok')
  assert.equal(result.repaired, true)
  assert.equal(result.recreated, false)
})

test('provider 静默不动时，回来再问一次才会发现副本仍不可用', () => {
  // git provider 在路径越界时直接 return：只看它的返回会被骗过去。
  const fake = fakeWorkspace({ state: 'missing', repair: () => 'ok' })
  const result = ensureCopyAt({ workspace: fake.workspace, room, path: '/copy' })
  assert.equal(result.state, 'ok')
  assert.equal(result.recreated, true)
  assert.equal(result.repaired, false)
})

test('刷新失败但按源仓库重建成功，仍然算可用', () => {
  let current = 'broken'
  const workspace = {
    probeWorktree: () => current,
    refreshReviewCopy: () => { throw new Error('checkout 失败') },
    repairReviewCopy: () => { current = 'ok'; return true },
  }
  const result = ensureCopyAt({ workspace, room, path: '/copy' })
  assert.equal(result.state, 'ok')
  assert.equal(result.repaired, true)
})

test('重建也回到这一拍复核的候选提交，不按源仓库 HEAD 重建', () => {
  let current = 'broken'
  const seen = []
  const workspace = {
    probeWorktree: () => current,
    refreshReviewCopy: () => { throw new Error('checkout 失败') },
    repairReviewCopy: payload => {
      seen.push(payload)
      current = 'ok'
      return true
    },
  }
  ensureCopyAt({ workspace, room, path: '/copy', ref: 'candidate-1' })
  assert.equal(seen[0].branch, 'candidate-1')
})

test('刷新和重建都不行时如实抛错，带最后看到的状态', () => {
  const fake = fakeWorkspace({ state: 'broken', refresh: () => 'broken', repair: () => 'broken' })
  assert.throws(
    () => ensureCopyAt({ workspace: fake.workspace, room, path: '/copy' }),
    /复核副本不可用（broken）/,
  )
})

test('没有刷新能力的 provider：能用就接着用，不能用就报', () => {
  const fake = fakeWorkspace({ state: 'ok' })
  delete fake.workspace.refreshReviewCopy
  assert.deepEqual(
    ensureCopyAt({ workspace: fake.workspace, room, path: '/copy' }),
    { state: 'ok', repaired: false, recreated: false },
  )
  const missing = fakeWorkspace({ state: 'missing' })
  delete missing.workspace.refreshReviewCopy
  assert.throws(() => ensureCopyAt({ workspace: missing.workspace, room, path: '/copy' }), /missing/)
})

test('对账只修坏掉的副本，能修就报 ok，修不了保留原状态', () => {
  const repairable = fakeWorkspace({ state: 'broken', repair: () => 'ok' })
  assert.equal(restoreCopy({ workspace: repairable.workspace, room, path: '/copy' }), 'ok')

  const hopeless = fakeWorkspace({ state: 'broken', repair: () => 'broken' })
  assert.equal(restoreCopy({ workspace: hopeless.workspace, room, path: '/copy' }), 'broken')

  // 派生副本被删掉了：按源仓库重建，不让房间停在“副本不可用”。
  const absent = fakeWorkspace({ state: 'missing', repair: () => 'ok' })
  assert.equal(restoreCopy({ workspace: absent.workspace, room, path: '/copy' }), 'ok')
  assert.equal(absent.seen.length, 1)
})

test('对账不碰健康的副本', () => {
  const fake = fakeWorkspace({ state: 'ok', repair: () => 'ok' })
  assert.equal(restoreCopy({ workspace: fake.workspace, room, path: '/copy' }), 'ok')
  assert.equal(fake.seen.length, 0)
})
