import assert from 'node:assert/strict'
import test from 'node:test'
import { studioView } from './view.js'

const actions = {
  send: () => {},
  retry: () => {},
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
