import assert from 'node:assert/strict'
import test from 'node:test'
import { studioIssuesOf, studioRetroOf } from './issues.js'

test('studio stages become issues without a second state', () => {
  const issues = studioIssuesOf({
    stages: [
      { title: '实现', state: 'passed', deliverable: '导出按钮能用' },
      { title: '复核', state: 'active' },
      { title: '交付', state: 'pending' },
    ],
  })
  assert.deepEqual(issues.map(issue => [issue.id, issue.state]), [
    ['stage-0', 'done'],
    ['stage-1', 'in_progress'],
    ['stage-2', 'todo'],
  ])
})

test('a clean studio has no friction', () => {
  const retro = studioRetroOf({}, [])
  assert.deepEqual(retro.items, [])
  assert.equal(retro.summary, '这次没有明显摩擦')
})

test('reworks quote the latest reason', () => {
  const retro = studioRetroOf({}, [
    { kind: 'rework', text: '测试没过' },
    { kind: 'message', text: '继续' },
    { kind: 'rework', text: '少了一个边界' },
  ])
  assert.equal(retro.items[0].kind, 'rework')
  assert.match(retro.items[0].text, /重做 2 次：少了一个边界/)
  assert.match(retro.items[0].suggestion, /验收/)
})

test('a slow step says where the time went, and a fast one stays quiet', () => {
  const room = {
    stages: [{ title: '实现' }],
    stageTimes: [
      { stage: 0, roleKind: 'executor', ms: 37_000 },
      { stage: 0, roleKind: 'verifier', ms: 135_000 },
    ],
  }
  const retro = studioRetroOf(room, [])
  assert.equal(retro.items[0].kind, 'time')
  assert.equal(retro.items[0].text, '第 1 步用了 2 分 52 秒，其中验收 2 分 15 秒')
  // 快的一步不解释自己：复盘里只有摩擦，没有秒表。
  const fast = studioRetroOf({ stages: [{ title: '实现' }], stageTimes: [{ stage: 0, roleKind: 'executor', ms: 25_000 }] }, [])
  assert.deepEqual(fast.items, [])
})

test('timeouts are their own friction item', () => {
  const retro = studioRetroOf({}, [{ kind: 'review_timeout' }])
  assert.deepEqual(retro.items.map(item => item.kind), ['timeout'])
})

test('blocked boundary crossings show up in the retro, with the steps they happened on', () => {
  const retro = studioRetroOf({
    frictions: [
      { stage: 0, kind: 'read-boundary', detail: '别人的副本' },
      { stage: 1, kind: 'write-boundary', detail: 'a.txt' },
      { stage: 1, kind: 'write-boundary', detail: 'b.txt' },
    ],
  }, [])
  const item = retro.items.find(entry => entry.kind === 'friction')
  assert.ok(item, '摩擦要有读者')
  assert.match(item.text, /有 3 次碰到了不该动的东西/)
  assert.match(item.text, /第 1、2 步/)
  assert.match(item.suggestion, /放宽/)
})

test('studio retro keeps at most three items', () => {
  const retro = studioRetroOf({}, [
    { kind: 'rework', text: 'a' },
    { kind: 'review_timeout' },
  ])
  assert.ok(retro.items.length <= 3)
  assert.equal(retro.items.length, 2)
})
