import { expect, test } from '@playwright/test'

const member = (id, name, role, roleKind) => ({
  id,
  name,
  role,
  roleKind,
  permissions: {},
  body: { kind: 'base', ref: `bot-${id}`, name },
})

const members = [
  member('planner', '规划师', 'lead', 'planner'),
  member('worker', '执行官', 'worker', 'executor'),
  member('verifier', '验收员', 'verifier', 'verifier'),
]

const completedRound = {
  id: 'round-1',
  roomId: 'room-1',
  projectId: 'project-1',
  ordinal: 1,
  status: 'completed',
  name: '先做一个原型',
  goal: '先做一个原型',
  startedAt: Date.now() - 60_000,
  completedAt: Date.now() - 30_000,
  completedCommit: 'abc12345',
}

const studio = over => ({
  id: 'room-1',
  kind: 'room',
  roomType: 'studio',
  name: '长期工作间',
  goal: '先做一个原型',
  state: 'idle',
  live: true,
  demo: false,
  defaultProjectId: 'project-1',
  workRound: completedRound,
  members,
  messages: [],
  stages: [{ title: '实现', kind: 'deliverable', state: 'passed', acceptance: 'npm test' }],
  modeCapabilities: { stages: true },
  capabilities: {},
  independenceLabel: '独立复核',
  delivery: { changedFiles: ['src/a.js'] },
  ...over,
})


const openHistory = async page => {
  await page.getByRole('button', { name: /^管理 / }).first().click()
  await page.getByRole('menuitem', { name: '历史' }).click()
}

test('an old round opens as a read-only record, not the current round', async ({ page, request }) => {
  const base = await (await request.get('/api/state')).json()
  const currentRound = {
    ...completedRound,
    id: 'round-2',
    ordinal: 2,
    status: 'active',
    name: '修登录超时',
    goal: '修登录超时',
    completedAt: null,
    completedCommit: null,
  }
  const oldMessage = {
    id: 'message-old',
    roomId: 'room-1',
    kind: 'chat',
    authorId: 'planner',
    text: '第一轮做完了，原型能跑。',
    ts: Date.now() - 45_000,
    seq: 1,
  }
  const state = {
    ...base,
    rooms: [studio({
      state: 'active',
      goal: '修登录超时',
      workRound: currentRound,
      rounds: [completedRound, currentRound],
      stages: [{ title: '修登录超时', kind: 'deliverable', state: 'active', acceptance: 'npm test' }],
      delivery: null,
    })],
    projects: [],
  }
  const historyRoom = studio({
    state: 'idle',
    goal: '先做一个原型',
    workRound: completedRound,
    messages: [oldMessage],
    delivery: { changedFiles: ['src/a.js'] },
  })
  await page.route('**/api/state', route => route.fulfill({ json: state }))
  await page.route('**/api/rooms/room-1/rounds/round-1', route => route.fulfill({
    json: { round: completedRound, room: historyRoom, messages: [oldMessage] },
  }))
  await page.goto('/')

  await page.getByRole('button', { name: /长期工作间/ }).first().click()
  await openHistory(page)
  await page.getByRole('button', { name: /先做一个原型/ }).click()

  await expect(page.getByText('旧轮只能查看；要接着做，回到工作室开新一轮。')).toBeVisible()
  await expect(page.getByText('第一轮做完了，原型能跑。')).toBeVisible()

  await page.getByRole('button', { name: '← 回到工作室' }).click()
  await expect(page.getByRole('heading', { name: '历史' })).toHaveCount(0)
})

test('a studio without a project can still open its old rounds', async ({ page, request }) => {
  const base = await (await request.get('/api/state')).json()
  const currentRound = {
    ...completedRound,
    id: 'round-2',
    ordinal: 2,
    status: 'active',
    name: '修登录超时',
    goal: '修登录超时',
    completedAt: null,
    completedCommit: null,
  }
  const state = {
    ...base,
    rooms: [studio({
      state: 'active',
      goal: '修登录超时',
      workRound: currentRound,
      rounds: [completedRound, currentRound],
      defaultProjectId: null,
      stages: [{ title: '修登录超时', kind: 'deliverable', state: 'active', acceptance: 'npm test' }],
      delivery: null,
    })],
    projects: [],
  }
  const historyRoom = studio({ state: 'idle', goal: '先做一个原型', workRound: completedRound, messages: [] })
  await page.route('**/api/state', route => route.fulfill({ json: state }))
  await page.route('**/api/rooms/room-1/rounds/round-1', route => route.fulfill({
    json: { round: completedRound, room: historyRoom, messages: [] },
  }))
  await page.goto('/')

  await page.getByRole('button', { name: /长期工作间/ }).first().click()
  await openHistory(page)
  await expect(page.getByText('2 轮')).toBeVisible()
  await page.getByRole('button', { name: /先做一个原型/ }).click()
  await expect(page.getByText('旧轮只能查看；要接着做，回到工作室开新一轮。')).toBeVisible()
})

test('runs of one goal read as one goal in history', async ({ page, request }) => {
  const base = await (await request.get('/api/state')).json()
  const goal = '每周挑 5 个值得看的 GitHub 项目'
  const first = {
    ...completedRound,
    id: 'round-1',
    goalId: 'goal-1',
    ordinal: 1,
    name: goal,
    goal,
  }
  const second = {
    ...first,
    id: 'round-2',
    ordinal: 2,
    startedAt: Date.now() - 20_000,
    completedAt: Date.now() - 10_000,
  }
  const state = {
    ...base,
    rooms: [studio({ goal, workRound: second, rounds: [first, second], delivery: null })],
    projects: [],
  }
  await page.route('**/api/state', route => route.fulfill({ json: state }))
  await page.goto('/')

  await page.getByRole('button', { name: /长期工作间/ }).first().click()
  const fold = page.getByRole('button', { name: /这件事之前做过 1 次 · 看历史/ })
  await expect(fold).toBeVisible()
  await fold.click()
  await expect(page.getByText('当前 · 2 次 · 已交付')).toBeVisible()
  await expect(page.locator('.crew-project-goal[data-current="true"]')).toBeVisible()
  await expect(page.getByRole('button', { name: /第 1 轮/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /第 2 轮/ })).toBeVisible()
})

test('an older goal stays folded in history until opened', async ({ page, request }) => {
  const base = await (await request.get('/api/state')).json()
  const oldGoal = '上一件事'
  const oldFirst = {
    ...completedRound,
    id: 'round-old-1',
    goalId: 'goal-old',
    ordinal: 1,
    name: oldGoal,
    goal: oldGoal,
  }
  const oldSecond = {
    ...oldFirst,
    id: 'round-old-2',
    ordinal: 2,
    startedAt: Date.now() - 40_000,
    completedAt: Date.now() - 20_000,
  }
  const current = {
    ...completedRound,
    id: 'round-current',
    goalId: 'goal-current',
    ordinal: 3,
    name: '当前这件事',
    goal: '当前这件事',
  }
  const state = {
    ...base,
    rooms: [studio({
      goal: current.goal,
      workRound: current,
      rounds: [oldFirst, oldSecond, current],
      delivery: null,
    })],
    projects: [],
  }
  await page.route('**/api/state', route => route.fulfill({ json: state }))
  await page.goto('/')

  await page.getByRole('button', { name: /长期工作间/ }).first().click()
  await openHistory(page)
  const oldGroup = page.locator('.crew-project-goal-details').first()
  await expect(oldGroup.getByText('上一件事')).toBeVisible()
  await expect(oldGroup.getByRole('button', { name: /第 1 轮/ })).toBeHidden()
  await oldGroup.locator('summary').click()
  await expect(oldGroup.getByRole('button', { name: /第 1 轮/ })).toBeVisible()
})

test('an earlier message window can be loaded from the room', async ({ page, request }) => {
  const base = await (await request.get('/api/state')).json()
  const older = {
    id: 'message-old',
    roomId: 'room-1',
    kind: 'chat',
    authorId: 'worker',
    text: '更早的记录',
    ts: Date.now() - 120_000,
    seq: 1,
  }
  const room = studio({
    state: 'idle',
    messages: [],
    window: { messages: 400, hasEarlier: true },
  })
  const wider = studio({
    state: 'idle',
    messages: [older],
    window: { messages: 800, hasEarlier: false },
  })
  const state = { ...base, rooms: [room], projects: [] }
  await page.route('**/api/rooms/room-1*', route => {
    const url = new URL(route.request().url())
    return route.fulfill({ json: { room: url.searchParams.get('messages') === '800' ? wider : room } })
  })
  await page.route('**/api/state', route => route.fulfill({ json: state }))
  await page.goto('/')

  await page.getByRole('button', { name: /长期工作间/ }).first().click()
  await page.getByRole('button', { name: '加载更早的记录' }).click()
  await expect(page.getByText('更早的记录')).toBeVisible()
})

test('history search narrows a long round list', async ({ page, request }) => {
  const base = await (await request.get('/api/state')).json()
  const goals = ['修登录', '导出报告', '修登录', '做首页', '导出报告', '做首页']
  const rounds = goals.map((goal, index) => ({
    ...completedRound,
    id: `round-${index + 1}`,
    goalId: `goal-${goal}`,
    ordinal: index + 1,
    name: goal,
    goal,
    startedAt: Date.now() - (6 - index) * 60_000,
    completedAt: Date.now() - (6 - index) * 50_000,
  }))
  const current = rounds[rounds.length - 1]
  const state = {
    ...base,
    rooms: [studio({ goal: current.goal, workRound: current, rounds, delivery: null })],
    projects: [],
  }
  await page.route('**/api/state', route => route.fulfill({ json: state }))
  await page.goto('/')

  await page.getByRole('button', { name: /长期工作间/ }).first().click()
  await openHistory(page)
  const search = page.getByRole('searchbox', { name: '搜索历史' })
  await expect(search).toBeVisible()
  await search.fill('导出')
  await expect(page.getByText('导出报告').first()).toBeVisible()
  await expect(page.getByText('修登录')).toHaveCount(0)
})

test('history opens for a room that is not the currently selected one', async ({ page, request }) => {
  const base = await (await request.get('/api/state')).json()
  const state = {
    ...base,
    rooms: [
      studio({ id: 'room-1', name: '长期工作间', rounds: [completedRound] }),
      studio({ id: 'room-2', name: '第二间工作间', rounds: [completedRound] }),
    ],
    projects: [],
  }
  await page.route('**/api/state', route => route.fulfill({ json: state }))
  await page.goto('/')
  await page.getByRole('button', { name: /^长期工作间/ }).first().click()
  const row = page.locator('.crew-side-row', { hasText: '第二间工作间' }).first()
  await row.hover()
  await row.getByRole('button', { name: /^管理 / }).click()
  await page.getByRole('menuitem', { name: '历史' }).click()
  await expect(page.getByText('1 轮')).toBeVisible()
  await expect(page.getByRole('heading', { name: '历史' })).toBeVisible()
})
