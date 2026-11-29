import assert from 'node:assert/strict'
import test from 'node:test'
import { studioView } from './view.js'

const actions = {
  send: () => {},
  retry: async () => ({ ok: true }),
  verify: () => {},
  rework: () => {},
  selectRoom: () => {},
  swapBody: () => {},
  resume: () => {},
}

test('a studio connection signal retries the room instead of opening the panel', () => {
  let resumed = 0
  const tree = studioView.header({
    room: {
      id: 'room-studio',
      name: '写欢迎语',
      state: 'active',
      live: true,
      stages: [],
      messages: [],
      needsYou: { kind: 'connection', label: '连接断了' },
    },
    actions: { ...actions, resume: () => { resumed += 1 } },
  })
  const island = tree.props.children.find(node => typeof node?.props?.onSignalAction === 'function')
  assert.ok(island)
  assert.equal(island.props.onSignalAction({ needs: 'connection' }, {}), true)
  assert.equal(resumed, 1)
  assert.equal(island.props.onSignalAction({ needs: 'decision' }, {}), false)
})

test('a stopped round continues instead of becoming a new goal', () => {
  const stopped = { workRound: { status: 'stopped' }, state: 'idle', stages: [] }
  assert.equal(studioView.canStartRound({ room: stopped }), false)
  assert.match(studioView.composerPlaceholder({ room: stopped, members: [] }), /接着这一轮/)
  const delivered = { workRound: { status: 'completed' }, state: 'idle', stages: [] }
  assert.equal(studioView.canStartRound({ room: delivered }), true)
})

test('a blocked step asks for the action its stage can take', () => {
  const calls = []
  const tree = studioView.header({
    room: { id: 'room-studio', name: '写欢迎语', state: 'active', live: true, stages: [], messages: [] },
    actions: {
      ...actions,
      send: text => calls.push(['send', text]),
      retry: (stage, note) => calls.push(['retry', stage, note]),
    },
  })
  const island = tree.props.children.find(node => typeof node?.props?.onSignalAction === 'function')
  // 等方案的一步：催规划师再试一次，不调用平台会拒绝的 retry。
  assert.equal(island.props.onSignalAction({ needs: 'blocked', stage: 0, stageKind: 'decision' }), true)
  assert.deepEqual(calls, [['send', '继续']])
  // 有交付的一步：真的重做这一步。
  assert.equal(island.props.onSignalAction({ needs: 'blocked', stage: 1, stageKind: 'deliverable' }), true)
  assert.deepEqual(calls[1], ['retry', 1, ''])
})

test('a stalled parallel stage retries when 去处理 is clicked, and a refusal is shown', async () => {
  const calls = []
  const notices = []
  const tree = studioView.header({
    room: { id: 'room-studio', name: '写欢迎语', state: 'active', live: true, stages: [], messages: [] },
    actions: {
      ...actions,
      retry: async (stage, note) => { calls.push(['retry', stage, note]); return { ok: false, error: '这一步不能重做' } },
      notice: text => notices.push(text),
    },
  })
  const island = tree.props.children.find(node => typeof node?.props?.onSignalAction === 'function')
  assert.equal(island.props.onSignalAction({ needs: 'parallel', stage: 2, stageKind: 'deliverable' }), true)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(calls, [['retry', 2, '']])
  assert.deepEqual(notices, ['这一步不能重做'])
})

test('a merge conflict signal hands back to the panel so it scrolls to its card', () => {
  const tree = studioView.header({
    room: { id: 'room-studio', name: '写欢迎语', state: 'active', live: true, stages: [], messages: [] },
    actions,
  })
  const island = tree.props.children.find(node => typeof node?.props?.onSignalAction === 'function')
  assert.equal(island.props.onSignalAction({ needs: 'merge', stage: 1 }, {}), false)
})

test('a review-timeout signal really asks for a review or a redo', () => {
  // 岛上那两个按钮以前被“决策类信号”的分支吞掉：点击后什么都不发生。
  const calls = []
  const tree = studioView.header({
    room: { id: 'room-studio', name: '写欢迎语', state: 'active', live: true, stages: [], messages: [] },
    actions: {
      ...actions,
      verify: stage => calls.push(['verify', stage]),
      rework: (stage, note) => calls.push(['rework', stage, note]),
    },
  })
  const island = tree.props.children.find(node => typeof node?.props?.onSignalAction === 'function')
  const signal = { kind: 'decision', needs: 'review-timeout', stage: 1 }
  assert.equal(island.props.onSignalAction(signal, 'verify'), true)
  assert.equal(island.props.onSignalAction(signal, 'rework'), true)
  assert.deepEqual(calls, [['verify', 1], ['rework', 1, '']])
})

test('a stalled step sends the user to retry, not nowhere', () => {
  const calls = []
  const tree = studioView.header({
    room: { id: 'room-studio', name: '写欢迎语', state: 'active', live: true, stages: [], messages: [] },
    actions: { ...actions, retry: async stage => { calls.push(['retry', stage]); return { ok: true } }, send: text => calls.push(['send', text]) },
  })
  const island = tree.props.children.find(node => typeof node?.props?.onSignalAction === 'function')
  assert.equal(island.props.onSignalAction({ kind: 'decision', needs: 'stalled', stage: 0, stageKind: 'deliverable' }, undefined), true)
  return Promise.resolve().then(() => {
    assert.deepEqual(calls, [['retry', 0]])
  })
})
