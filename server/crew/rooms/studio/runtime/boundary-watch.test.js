import assert from 'node:assert/strict'
import test from 'node:test'
import { createBoundaryWatch, watchedChangesOf } from './boundary-watch.js'

const setup = ({ scopes = {}, changes = {}, onViolation = () => {} } = {}) => {
  const timers = []
  const cleared = []
  const watch = createBoundaryWatch({
    scopeOf: memberId => scopes[memberId] ?? null,
    changesOf: memberId => changes[memberId] ?? null,
    onViolation,
    intervalMs: 1,
    settleMs: 0,
    setTimer: fn => {
      timers.push(fn)
      return { fn }
    },
    clearTimer: handle => cleared.push(handle),
  })
  return { watch, timers, cleared }
}

test('回合中只看已跟踪文件：新加的文件留到交回再判', () => {
  // 证明还没写，证明点名的辅助脚本要交回时才认得出来；回合中判它会把合法的新文件当成越界。
  assert.deepEqual(
    watchedChangesOf({ files: ['src/a.js', 'test/new.test.js'], status: ' M src/a.js\n?? test/new.test.js\n' }),
    ['src/a.js'],
  )
  assert.deepEqual(watchedChangesOf({ files: ['test/'], status: '?? test/\n' }), [])
  assert.deepEqual(watchedChangesOf(null), [])
})

test('包外文件一被改就停人，并只说一次', async () => {
  const violations = []
  const { watch, timers, cleared } = setup({
    scopes: { m1: { root: '/repo', stageIndex: 2, allowed: ['src/a.js'], reserved: [] } },
    changes: { m1: { files: ['docs/x.md'], status: ' M docs/x.md\n' } },
    onViolation: item => violations.push(item),
  })
  watch.watch('m1')
  await timers[0]()
  assert.deepEqual(violations, [{ memberId: 'm1', stageIndex: 2, files: ['docs/x.md'], root: '/repo' }])
  // 停下之后不再看：放行的机会只在停之前。
  assert.equal(watch.watching().size, 0)
  assert.equal(cleared.length, 1)
})

test('包里和放行的文件都不算越界', async () => {
  const violations = []
  const { watch, timers } = setup({
    // 申请扩包得到的放行，写边界已经并进 allowed；这里用同一份。
    scopes: { m1: { root: '/repo', stageIndex: 0, allowed: ['src/a.js', 'test/check.test.js'], reserved: [] } },
    changes: { m1: { files: ['test/check.test.js', 'test/new.test.js'], status: ' M test/check.test.js\n?? test/new.test.js\n' } },
    onViolation: item => violations.push(item),
  })
  watch.watch('m1')
  await timers[0]()
  assert.deepEqual(violations, [])
})

test('别人的包认领的文件，连新加都不算辅助', async () => {
  const violations = []
  const { watch, timers } = setup({
    scopes: { m1: { root: '/repo', stageIndex: 0, allowed: ['src/a.js'], reserved: ['src/export.js'] } },
    changes: { m1: { files: ['src/export.js'], status: ' M src/export.js\n' } },
    onViolation: item => violations.push(item),
  })
  watch.watch('m1')
  await timers[0]()
  assert.deepEqual(violations[0].files, ['src/export.js'])
})

test('没有指派或没有包时自己停表，不空转', async () => {
  const violations = []
  const { watch, timers, cleared } = setup({
    scopes: {},
    changes: {},
    onViolation: item => violations.push(item),
  })
  watch.watch('m1')
  await timers[0]()
  assert.deepEqual(violations, [])
  assert.equal(watch.watching().size, 0)
  assert.equal(cleared.length, 1)
})

test('读不到改动时不猜、不拦', async () => {
  const violations = []
  const { watch, timers } = setup({
    scopes: { m1: { root: '/repo', stageIndex: 0, allowed: ['src/a.js'], reserved: [] } },
    changes: { m1: { unread: true, files: [] } },
    onViolation: item => violations.push(item),
  })
  watch.watch('m1')
  await timers[0]()
  assert.deepEqual(violations, [])
  assert.equal(watch.watching().size, 1)
})
