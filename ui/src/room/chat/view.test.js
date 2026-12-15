import assert from 'node:assert/strict'
import { createElement as h } from 'react'
import test from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { GoalIslandHeader } from '../../goal-island/adapter.js'
import { ReceiptIntake } from './receipt-intake.js'
import { chatView } from './view.js'
import { StatePanel } from '../../state-panel.js'

const actions = {
  approval: () => {},
  continueChat: () => {},
  resumeChat: () => {},
  startStudio: () => {},
  selectRoom: () => {},
}

test('the chat header is the same goal island as the studio', () => {
  const tree = chatView.header({
    room: {
      id: 'room-chat',
      name: '圆桌',
      goal: '讨论交付边界',
      state: 'active',
      chat: { phase: 'discussing' },
      messages: [],
    },
    members: [],
    actions,
  })
  assert.equal(tree.type, GoalIslandHeader)
})

test('a reconnecting room lets the pet say it, without an extra row', () => {
  const tree = chatView.header({
    room: {
      id: 'room-chat',
      name: '圆桌',
      goal: '讨论交付边界',
      state: 'active',
      chat: { phase: 'discussing' },
      messages: [],
    },
    state: { phase: 'reconnecting' },
    members: [],
    actions,
  })
  assert.equal(tree.type, GoalIslandHeader)
  assert.equal(tree.props.say, '连接中断，正在重连…')
  assert.match(renderToStaticMarkup(tree), /pet-say/)
  assert.match(renderToStaticMarkup(tree), /连接中断，正在重连/)
})

test('a paused chat room shows the fix instead of hiding it in the sidebar', () => {
  const html = renderToStaticMarkup(chatView.header({
    room: {
      id: 'room-chat',
      name: '圆桌',
      goal: '讨论交付边界',
      state: 'paused',
      pauseReason: 'member_error',
      memberError: { memberId: 'worker', kind: 'auth' },
      chat: { phase: 'discussing' },
      messages: [],
    },
    members: [],
    actions: { ...actions, resume: () => {}, swapBody: () => {} },
  }))
  assert.match(html, /重新登录/)
  assert.match(html, /继续/)
})

test('the chat header leaves the crew to the sidebar', () => {
  const html = renderToStaticMarkup(chatView.header({
    room: {
      id: 'room-chat',
      name: '圆桌',
      goal: '讨论交付边界',
      state: 'active',
      chat: { phase: 'discussing' },
      messages: [],
      busyMembers: ['worker'],
    },
    members: [{ id: 'worker', name: '甲', role: 'worker', body: { engine: 'pi', model: 'deepseek-flash' } }],
    actions,
  }))
  assert.match(html, /crew-goal-island/)
  assert.match(html, /圆桌/)
  assert.doesNotMatch(html, /成员状态/)
  assert.doesNotMatch(html, /发言中/)
})

test('a chat host reading input keeps one identity on the island', () => {
  // 真房：Lodge 正在看输入，岛上却显示工作室兜底出来的“规划师 · 正在处理”。
  const html = renderToStaticMarkup(chatView.header({
    room: {
      id: 'room-lodge',
      name: 'Lodge',
      hostLabel: 'Lodge',
      state: 'active',
      roomType: 'chat',
      modeCapabilities: { stages: false },
      chat: { phase: 'discussing', hostThinking: true },
      messages: [{ id: 'm1', kind: 'chat', authorId: 'you', text: '我说的是引擎', ts: Date.now() }],
      members: [],
    },
    members: [],
    actions,
  }))
  assert.match(html, /Lodge/)
  assert.doesNotMatch(html, /规划师/)
  assert.doesNotMatch(html, /正在处理/)
})

test('the island carries one pet, busy while working and settled when done', () => {
  const busy = renderToStaticMarkup(chatView.header({
    room: {
      id: 'room-chat',
      name: '圆桌',
      goal: '讨论交付边界',
      state: 'active',
      chat: { phase: 'discussing' },
      messages: [],
      busyMembers: ['worker'],
    },
    members: [],
    actions,
  }))
  assert.match(busy, /class="pet"[^>]*data-state="busy"/)
  assert.match(busy, /data-state="busy"[^>]*data-gait="run"/)
  assert.match(busy, /pet-art/)
  // 安静聊天收成小胶囊时，灵宠仍在小胶囊上陪着，不随胶囊消失。
  const idle = renderToStaticMarkup(chatView.header({
    room: {
      id: 'room-chat',
      name: '圆桌',
      goal: '讨论交付边界',
      state: 'active',
      chat: { phase: 'discussing' },
      messages: [],
    },
    members: [],
    actions,
  }))
  assert.match(idle, /data-mini="true"/)
  assert.match(idle, /class="pet"[^>]*data-state="rest"/)
  const done = renderToStaticMarkup(h(GoalIslandHeader, {
    room: {
      id: 'room-studio',
      name: '做出来',
      goal: '把结尾改好',
      state: 'idle',
      workRound: { id: 'round-1', status: 'completed' },
      stages: [{ title: '改结尾', state: 'passed' }],
      messages: [],
    },
    members: [],
    onOpenRoom: () => {},
  }))
  assert.match(done, /class="pet"[^>]*data-state="done"/)
})

test('the chat transcript leaves the room review out', () => {
  const html = renderToStaticMarkup(chatView.transcript({
    room: {
      id: 'room-chat',
      name: '圆桌',
      goal: '讨论交付边界',
      state: 'active',
      chat: { phase: 'discussing', running: false },
      messages: [],
    },
    members: [],
    actions,
  }))
  assert.doesNotMatch(html, /房间复盘/)
  assert.doesNotMatch(html, /room-review/)
})

test('a demo chat says it cannot continue instead of promising a reply', () => {
  assert.equal(
    chatView.composerPlaceholder({ room: { state: 'complete', demo: true, live: false } }),
    '示例房间不接模型 · 已停在结论',
  )
})

test('a chat room shows the receipt strip before its timeline', () => {
  const receipt = {
    result: '发布检查',
    completeness: '2/2 阶段完成',
    checks: ['2/2 项检查通过'],
    openQuestions: [],
  }
  const tree = chatView.transcript({ room: { id: 'room-chat', receipt }, members: [], actions })
  const [strip, timeline] = tree.props.children.filter(Boolean)
  assert.equal(strip.type, ReceiptIntake)
  assert.deepEqual(strip.props.receipt, receipt)
  assert.equal(timeline.props.room.id, 'room-chat')
})

test('a plain chat room has no receipt to show', () => {
  const tree = chatView.transcript({ room: { id: 'room-chat' }, members: [], actions })
  const [strip] = tree.props.children.filter(Boolean)
  assert.equal(strip.props.receipt, undefined)
})

test('an empty chat room invites a chat without demanding a conclusion', () => {
  const tree = chatView.transcript({
    room: { id: 'room-chat', state: 'active', messages: [], chat: {} },
    members: [],
    actions,
  })
  const [intro] = tree.props.children.filter(Boolean)
  assert.equal(intro.type, StatePanel)
  assert.match(intro.props.title, /随便聊聊/)
  assert.match(intro.props.body, /想聊就聊/)
  assert.doesNotMatch(intro.props.body, /工作室/)
})

test('a speaking member is left to the body status row', () => {
  const tree = chatView.typing({
    room: { id: 'room-chat', chat: { running: true, speaker: 'a' } },
    members: [{ id: 'a', name: '甲' }],
    locked: false,
  })
  assert.equal(tree, null)
})

test('the host shows a pending line while it reads the input', () => {
  const html = renderToStaticMarkup(chatView.typing({
    room: { chat: { hostThinking: true }, hostLabel: 'Lodge 主持' },
    members: [],
    locked: false,
  }))
  assert.match(html, /Lodge 主持 正在看/)
})

test('only the host summarizing gets a typing line', () => {
  const html = renderToStaticMarkup(chatView.typing({
    room: { id: 'room-chat', chat: { phase: 'summarizing' } },
    members: [],
    locked: false,
  }))
  assert.match(html, /正在总结/)
  assert.match(html, /crew-msg-chat/)
  assert.doesNotMatch(html, /crew-msg-avatar/)
})

test('a stopped chat round is resumed by typing, not by a second button', () => {
  const html = renderToStaticMarkup(chatView.transcript({
    room: {
      id: 'room-chat',
      state: 'active',
      messages: [],
      chat: { phase: 'discussing', running: false, interrupted: true },
    },
    members: [],
    actions,
  }))
  assert.doesNotMatch(html, /这一轮停下了/)
  assert.doesNotMatch(html, /继续这一轮/)
})

test('a conclusion offers one way into execution: the same room, no form', () => {
  const calls = []
  const execActions = { ...actions, execute: conclusionId => calls.push(conclusionId) }
  const tree = chatView.transcript({
    room: {
      id: 'room-chat',
      name: '圆桌',
      goal: '讨论交付边界',
      state: 'active',
      live: true,
      chat: { phase: 'concluded', running: false },
      members: [],
      messages: [
        { id: 'c1', kind: 'chat_conclusion', authorId: 'lodge', text: '结论：先做导出。', ts: 1, seq: 1 },
      ],
    },
    members: [],
    actions: execActions,
  })
  const html = renderToStaticMarkup(tree)
  assert.match(html, /开始执行/)
  // 不再出现“转成工作室”这类另开一间房的动作。
  assert.doesNotMatch(html, /转成工作室/)
})
