import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { GoalIsland } from './surface.js'

const actions = {
  toggleGoal: () => {},
  closeGoal: () => {},
  openSignal: () => {},
  actSignal: () => {},
  dismissSignal: () => {},
  pauseSignal: () => {},
  resumeSignal: () => {},
  advance: () => {},
}

const view = {
  status: 'active',
  idle: false,
  title: '欢迎语落地',
  number: 1,
  count: 3,
  barLabel: '目标对齐',
  segments: ['current', 'todo', 'todo'],
  stages: [
    { n: 1, title: '目标对齐', status: 'active', kind: 'current' },
    { n: 2, title: '写欢迎语', status: 'pending', kind: 'upcoming' },
    { n: 3, title: '验收与结论', status: 'pending', kind: 'upcoming' },
  ],
}

const room = {
  id: 'room-1',
  name: '欢迎语落地',
  state: 'active',
  admin: 'lead',
  members: ['lead'],
  busy: false,
  needsYou: { kind: 'decision', label: '待确认' },
}

const goal = {
  status: 'active',
  current: 0,
  objective: '做一个欢迎语',
  stages: view.stages.map(stage => ({ title: stage.title, status: stage.status, kind: stage.kind })),
}

const render = (mode, signal, roomOverride = {}, viewOverride = {}) => renderToStaticMarkup(h(GoalIsland, {
  room: { ...room, ...roomOverride },
  goal,
  view: { ...view, ...viewOverride },
  mode,
  signal,
  actions,
  pill: h('button', { className: 'bt-pill' }, '打开'),
}))

test('the island live line comes from the item chain', () => {
  const html = renderToStaticMarkup(h(GoalIsland, {
    room: { ...room, working: true, needsYou: null },
    goal,
    view,
    mode: 'closed',
    signal: null,
    actions,
    live: { text: '执行官 在做：写 hello.txt', action: 'view-progress' },
    pill: h('button', { className: 'bt-pill' }, '打开'),
  }))
  assert.match(html, /执行官 在做：写 hello\.txt/)
})

test('an inactive room shrinks to the initial mini pill with its status', () => {
  const html = render('closed')
  assert.match(html, /data-compact="true"/)
  assert.match(html, /data-mini="true"/)
  assert.match(html, /class="bt-goal-mini-title">目标对齐</)
  assert.doesNotMatch(html, /bt-goal-closed-kicker/)
  assert.doesNotMatch(html, /1\/3/)
})

test('a concluded chat mini says the round is over', () => {
  const html = render('closed', null, { name: '找人一起评' }, {
    kind: 'chat',
    title: '找人一起评',
    barLabel: '聊到这儿了',
  })
  assert.match(html, /bt-goal-mini-title">聊到这儿了/)
  assert.match(html, /找人一起评 · 聊到这儿了/)
})

test('an inactive studio mini shows one idle status, not the old step', () => {
  const html = render('closed', null, { needsYou: null }, { barLabel: '空闲中' })
  assert.match(html, /data-mini="true"/)
  assert.match(html, /class="bt-goal-mini-title">空闲中</)
  assert.doesNotMatch(html, /bt-goal-mini-title">目标对齐</)
})

test('an untouched chat island is only the chat mark, not a label', () => {
  const chatView = {
    status: 'active',
    idle: false,
    kind: 'chat',
    title: 'Lodge',
    number: 0,
    count: 1,
    barLabel: '正在聊',
    segments: ['current'],
    stages: [{ n: 1, title: '聊天', status: 'active', kind: 'current' }],
  }
  const html = render('closed', null, {
    lodge: true,
    messages: [{ kind: 'chat', authorId: 'lodge', text: '你好' }],
  }, chatView)
  assert.match(html, /data-mini="true"/)
  assert.doesNotMatch(html, /bt-goal-closed-copy/)
  assert.match(html, /bt-goal-mini-dot/)
  assert.match(html, /bt-goal-mini-title">空闲中/)
  assert.match(html, /aria-label="Lodge · 空闲中"/)
})

test('a chat island expands while a turn is running', () => {
  const chatView = {
    status: 'active',
    idle: false,
    kind: 'chat',
    title: 'Lodge',
    number: 0,
    count: 1,
    barLabel: '正在聊',
    segments: ['current'],
    stages: [{ n: 1, title: '聊天', status: 'active', kind: 'current' }],
  }
  const html = render('closed', null, {
    messages: [{ kind: 'chat', authorId: 'you', text: '在吗' }],
    working: true,
  }, chatView)
  assert.doesNotMatch(html, /data-mini="true"/)
  assert.match(html, /bt-goal-closed-title">正在聊/)
  assert.match(html, /data-live="true"/)
})

test('a working room says who is running, for how long, and what', () => {
  // 真房：房间里只有“进行中”，人不知道在等什么、等了多久。
  const now = Date.now()
  const html = render('closed', null, {
    state: 'active',
    needsYou: null,
    working: true,
    busyMembers: ['worker'],
    members: [
      { id: 'lead', name: '规划师', role: 'lead' },
      { id: 'worker', name: '执行官', role: 'worker' },
    ],
    stages: [{ title: '写欢迎语', state: 'active' }],
    messages: [{
      kind: 'activity',
      authorId: 'worker',
      ts: now - 72_000,
      text: 'Bash',
      meta: { action: 'exec', target: 'node tools/check.mjs' },
    }],
  })
  // 时长排在动作前面：胶囊省略尾端时，时间不会被省略掉。
  assert.match(html, /执行官 · 1:1[0-9] · 运行命令 node tools\/check\.mjs/)
})

test('a decision renders one signal line and a dismiss control', () => {
  const html = render('decision', {
    key: 'decision:decision:0',
    kind: 'decision',
    tone: 'waiting',
    title: '第 1 步「目标对齐」有一处要你拍板',
    detail: '第 1 步 · 待确认',
  })
  assert.match(html, /data-mode="decision"/)
  assert.match(html, /class="bt-goal-closed-kicker">欢迎语落地</)
  assert.doesNotMatch(html, /data-compact="true"/)
  assert.match(html, /bt-goal-signal/)
  assert.match(html, /第 1 步「目标对齐」有一处要你拍板/)
  assert.match(html, /aria-label="收起这条提醒"/)
  assert.doesNotMatch(html, /bt-pill/)
})

test('a review timeout puts the fix in the signal itself', () => {
  const html = render('decision', {
    key: 'decision:review-timeout:1',
    kind: 'decision',
    needs: 'review-timeout',
    stage: 1,
    tone: 'paused',
    title: '第 2 步「查机票」我没能把这步验收完',
    detail: '已经自动重试过一次；再试一次，或者交给你看看。',
  })
  // 平台已经自己重试过：这里只留两个用户真能做的动作，不出现内部名词。
  assert.match(html, /再试一次/)
  assert.match(html, /交给我看看/)
  assert.doesNotMatch(html, /复核/)
  assert.doesNotMatch(html, /去处理/)
})

test('the open panel is the goal, its steps and where the work stands', () => {
  const html = render('open', null, { attention: [], needsYou: null, working: true })
  assert.match(html, /做一个欢迎语/)
  assert.match(html, /目标对齐/)
  assert.match(html, /进行中/)
  assert.doesNotMatch(html, /详情/)
  assert.doesNotMatch(html, /检查/)
})

test('the open panel lists every waiting item, including a subroom', () => {
  const html = render('open', null, {
    attention: [
      { kind: 'decision', stage: 0, label: '待确认' },
      { kind: 'decision', stage: 0, label: '待确认', roomId: 'child-1', roomName: '写欢迎语' },
    ],
  })
  assert.match(html, /待处理/)
  assert.match(html, /待确认/)
  assert.match(html, /写欢迎语/)
  assert.match(html, /去处理/)
})

test('a single waiting item keeps the old one-line warning', () => {
  const html = render('open', null, {
    attention: [{ kind: 'decision', stage: 0, label: '待确认' }],
  })
  assert.doesNotMatch(html, /待处理/)
  assert.match(html, /bt-goal-warn/)
})

test('a milestone renders a polite announcement and no dismiss control', () => {
  const html = render('peek', {
    key: 'msg:2',
    kind: 'milestone',
    tone: 'done',
    title: '第 2 步「写欢迎语」通过',
    detail: '下一步：验收与结论',
  })
  assert.match(html, /data-mode="peek"/)
  assert.match(html, /role="status"/)
  assert.match(html, /第 2 步「写欢迎语」通过/)
  assert.doesNotMatch(html, /收起这条提醒/)
})

test('a connection signal offers a retry, not a place to go', () => {
  const signal = {
    key: 'decision:connection:-',
    kind: 'decision',
    needs: 'connection',
    stage: null,
    tone: 'waiting',
    title: '连接断了',
    detail: 'Agent 掉线了；Lodge 会自动重连，也可以点重试。',
  }
  const html = render('decision', signal)
  assert.match(html, /bt-goal-signal-go">重试/)
  assert.doesNotMatch(html, /去处理/)
  assert.match(html, /连接断了/)
})

test('a blocked signal offers the action the platform can actually run', () => {
  const signal = {
    key: 'decision:blocked:0',
    kind: 'decision',
    needs: 'blocked',
    stage: 0,
    tone: 'paused',
    title: '第 1 步检查没通过',
    detail: '再试一次，或者交给你看看。',
  }
  // 停住的一步只有一个动作：再试一次。要不要退回重做，到房间里自己定。
  const waiting = render('decision', { ...signal, stageKind: 'decision' })
  assert.match(waiting, /bt-goal-signal-go">再试一次/)
  const deliverable = render('decision', { ...signal, stageKind: 'deliverable' })
  assert.match(deliverable, /bt-goal-signal-go">再试一次/)
  assert.doesNotMatch(waiting, /bt-goal-signal-go">去处理/)
})
