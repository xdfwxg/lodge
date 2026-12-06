import assert from 'node:assert/strict'
import test from 'node:test'
import { commandItemsOf } from './command-palette.js'

const roomOf = () => ({
  id: 'room-1',
  demo: false,
  goal: '建文件',
  repoPath: '/tmp/room',
  needsYou: null,
  stages: [
    { index: 0, title: '目标对齐', kind: 'decision', state: 'passed' },
    { index: 1, title: '新建 hello.txt', kind: 'deliverable', state: 'active' },
  ],
  messages: [
    { id: 'm1', authorId: 'w1', text: '改了 src/app.js 和 /tmp/room/hello.txt。' },
  ],
  delivery: {
    name: 'hello.txt',
    workspacePath: '/tmp/room',
    stages: [
      { index: 0, title: '目标对齐', kind: 'decision', state: 'passed', results: [] },
      {
        index: 1,
        title: '新建 hello.txt',
        kind: 'deliverable',
        state: 'passed',
        results: [{ resultText: '新建 hello.txt，内容为 hello。' }],
      },
    ],
    artifacts: [{ path: 'src/app.js' }],
    changedFiles: ['src/app.js'],
  },
})

test('one search list carries copy, rewind, retry and file actions', () => {
  const room = roomOf()
  const calls = []
  const items = commandItemsOf(room, {
    copy: text => calls.push(['copy', text]),
    rewind: stage => calls.push(['rewind', stage]),
    retry: stage => calls.push(['retry', stage]),
    openFile: (path, root) => calls.push(['open', path, root]),
  })
  const labels = items.map(item => item.label)
  assert.ok(labels.includes('复制结果'))
  assert.ok(labels.includes('退回重做'))
  assert.ok(labels.includes('重试这一步'))
  assert.match(items.find(item => item.label === '退回重做').keywords, /重试/)
  assert.equal(labels.filter(label => label === 'src/app.js' || label.endsWith('hello.txt')).length, 2)

  items.find(item => item.label === '复制结果').run()
  items.find(item => item.label === '退回重做').run()
  items.find(item => item.label === '重试这一步').run()
  items.find(item => item.label === 'src/app.js').run()
  assert.deepEqual(calls, [
    ['copy', '新建 hello.txt，内容为 hello。'],
    ['rewind', 1],
    ['retry', 1],
    ['open', 'src/app.js', '/tmp/room'],
  ])
})

test('a delivered demo has no rewind action', () => {
  const room = roomOf()
  room.demo = true
  assert.equal(commandItemsOf(room).some(item => item.label === '退回重做'), false)
})

test('copy falls back to the last member message when there is no delivery result', () => {
  const room = { messages: [{ authorId: 'w1', text: '结果是 hello。' }] }
  const items = commandItemsOf(room)
  assert.equal(items.find(item => item.label === '复制结果').hint, '结果是 hello。')
})

test('copy takes the result sentence, not the explanation after it', () => {
  const room = {
    messages: [],
    delivery: {
      stages: [{
        results: [{ resultText: '新建 hello.txt，内容为 hello。工作区不是 git 仓库，改用文件清单代替检查。' }],
      }],
    },
  }
  const items = commandItemsOf(room)
  assert.equal(items.find(item => item.label === '复制结果').hint, '新建 hello.txt，内容为 hello。')
})

test('a delivered room offers continue and history in the action list', () => {
  const room = { ...roomOf(), state: 'idle', workRound: { status: 'completed' } }
  const calls = []
  const items = commandItemsOf(room, {
    continue: () => calls.push('continue'),
    history: () => calls.push('history'),
  })
  const labels = items.map(item => item.label)
  assert.ok(labels.includes('接着做这件事'))
  assert.ok(labels.includes('历史'))
  items.find(item => item.label === '接着做这件事').run()
  items.find(item => item.label === '历史').run()
  assert.deepEqual(calls, ['continue', 'history'])
})

test('an active or demo room has history but no continue action', () => {
  for (const room of [
    { ...roomOf(), state: 'active', workRound: { status: 'active' } },
    { ...roomOf(), demo: true, state: 'idle', workRound: { status: 'completed' } },
  ]) {
    const labels = commandItemsOf(room).map(item => item.label)
    assert.ok(labels.includes('历史'))
    assert.equal(labels.includes('接着做这件事'), false)
  }
})
