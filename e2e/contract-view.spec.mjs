import { expect, test } from '@playwright/test'

const contract = {
  stageIndex: 0,
  stage: { index: 0, title: '写欢迎语', deliverable: '页面显示欢迎语', kind: 'deliverable' },
  goal: '把欢迎语写出来',
  packageSchemaVersion: 1,
  taskContentHash: `sha256:${'a'.repeat(64)}`,
  shortHash: 'aaaaaaaa',
  requirements: [{
    id: 'c1',
    statement: '页面显示欢迎语',
    observable: '打开页面能看到这句话',
    examples: [{ input: '打开页面', expect: '看到欢迎语' }],
    acceptanceKind: 'evidence',
    acceptanceWhy: '',
    check: {
      receiptId: 'cr-1',
      status: 'passed',
      command: 'npm test',
      exit: 0,
      vacuous: false,
      mutation: 'killed',
    },
  }],
  contract: {
    revision: 1,
    boundaries: ['只改页面'],
    nonGoals: [],
    assumptions: [],
  },
  stageState: 'passed',
  outcome: { pass: true, at: 1, reason: '' },
}

test('the studio opens a read-only contract page for this step', async ({ page, request }) => {
  expect((await request.post('/api/rooms/sample')).ok()).toBe(true)
  const state = await (await request.get('/api/state')).json()
  const room = state.rooms.find(item => item.roomType === 'studio')
  expect(room).toBeTruthy()
  room.contract = contract
  await page.route('**/api/state', route => route.fulfill({ json: state }))
  await page.route(`**/api/rooms/${room.id}`, route => route.fulfill({ json: { room } }))
  await page.goto('/')
  // 前面的用例可能留下别的房间；先明确选中带合同的那一间。
  const row = page.locator('.crew-side-row', { hasText: room.name }).first()
  if (await row.getAttribute('aria-current') !== 'page') await row.click()

  await expect(page.getByRole('button', { name: '这一步', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '这一步', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '这一步要交什么' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText(/第 1 步「写欢迎语」/)).toBeVisible()
  await expect(dialog.getByText('页面显示欢迎语').first()).toBeVisible()
  await expect(dialog.getByText('打开页面 → 看到欢迎语')).toBeVisible()
  await expect(dialog.getByText('通过', { exact: true })).toBeVisible()
  await expect(dialog.getByText('npm test')).toBeVisible()
  await expect(dialog.getByText('只改页面')).toBeVisible()
  await expect(dialog.getByText('内容 aaaaaaaa · 格式 v1')).toBeVisible()
  // 只读页没有自己的决定。
  await expect(dialog.getByRole('button', { name: '开始' })).toHaveCount(0)

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('a historical round opens the contract it was dispatched with', async ({ page, request }) => {
  expect((await request.post('/api/rooms/sample')).ok()).toBe(true)
  const state = await (await request.get('/api/state')).json()
  const room = state.rooms.find(item => item.roomType === 'studio')
  expect(room).toBeTruthy()
  const round = {
    id: 'round-old',
    roomId: room.id,
    ordinal: 1,
    status: 'completed',
    name: '旧的一轮',
    goal: '把旧导出做出来',
    startedAt: 1,
    completedAt: 2,
    completedCommit: 'abc12345',
  }
  const firstContract = {
    ...contract,
    stageIndex: 0,
    goal: '把旧导出做出来',
    taskContentHash: `sha256:${'b'.repeat(64)}`,
    shortHash: 'bbbbbbbb',
    stageState: 'passed',
    outcome: { pass: true, at: 2, reason: '' },
  }
  const secondContract = {
    ...contract,
    stageIndex: 1,
    stage: { index: 1, title: '发布', deliverable: '上线', kind: 'deliverable' },
    goal: '把旧导出发布',
    taskContentHash: `sha256:${'c'.repeat(64)}`,
    shortHash: 'cccccccc',
    stageState: 'passed',
    outcome: { pass: true, at: 2, reason: '' },
  }
  const historyContract = {
    ...secondContract,
    contracts: [firstContract, secondContract],
  }
  const historyRoom = {
    ...room,
    workRound: round,
    stages: [
      { ...contract.stage, state: 'passed' },
      { index: 1, title: '发布', kind: 'deliverable', state: 'passed' },
    ],
    contract: historyContract,
    messages: [],
  }
  room.rounds = [round]
  room.contract = contract
  await page.route('**/api/state', route => route.fulfill({ json: state }))
  await page.route(`**/api/rooms/${room.id}`, route => route.fulfill({ json: { room } }))
  await page.route(`**/api/rooms/${room.id}/rounds/${round.id}`, route => route.fulfill({
    json: { round, room: historyRoom, messages: [] },
  }))
  await page.goto('/')
  const row = page.locator('.crew-side-row', { hasText: room.name }).first()
  if (await row.getAttribute('aria-current') !== 'page') await row.click()

  await row.getByRole('button', { name: /^管理 / }).click()
  await page.getByRole('menuitem', { name: '历史' }).click()
  await page.getByRole('button', { name: /旧的一轮/ }).click()
  await expect(page.getByRole('heading', { name: '旧的一轮' })).toBeVisible()

  await page.getByRole('button', { name: '这一步', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '这一步要交什么' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('把旧导出发布')).toBeVisible()
  await expect(dialog.getByText('内容 cccccccc · 格式 v1')).toBeVisible()
  await page.selectOption('.crew-contract-picker', '0')
  await expect(dialog.getByText('把旧导出做出来')).toBeVisible()
  await expect(dialog.getByText('内容 bbbbbbbb · 格式 v1')).toBeVisible()
})
