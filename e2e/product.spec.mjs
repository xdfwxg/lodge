import { expect, test } from '@playwright/test'

// 示例房第一次发消息后会停下；草稿检查要排在它之前，否则输入框已经禁用。
test('a room keeps its unsent draft across a reload', async ({ page, request }) => {
  expect((await request.post('/api/rooms/sample')).ok()).toBe(true)
  await page.goto('/')

  await page.getByRole('combobox', { name: '房间消息' }).fill('先写到一半')
  await page.reload()
  const composer = page.getByRole('combobox', { name: '房间消息' })
  await expect(composer).toHaveValue('先写到一半')
  // 清空后草稿不该留着，免得下次进来看见旧话。
  await composer.fill('')
  await page.reload()
  await expect(page.getByRole('combobox', { name: '房间消息' })).toHaveValue('')
})

test('new room dialog, sample chat and archive restore', async ({ page, request }) => {
  expect((await request.post('/api/rooms/sample', { data: { kind: 'chat' } })).ok()).toBe(true)
  await page.goto('/')
  await expect(page.getByRole('button', { name: /^示例：把「朏朏住在灵动岛上」聊成一个方向，聊到这儿了$/ })).toBeVisible()

  await page.getByRole('button', { name: '新建房间' }).click()
  await expect(page.getByRole('heading', { name: '新房间' })).toBeVisible()
  // 主路径只留目标和文件夹；房间名、权限和电脑工作区默认收进高级选项。
  const advanced = page.locator('details.crew-advanced')
  await expect(advanced).toHaveCount(1)
  await expect(advanced).not.toHaveAttribute('open', '')
  await expect(advanced.locator('summary')).toContainText('权限：标准')
  await advanced.locator('summary').click()
  await expect(page.getByLabel('房间名')).toBeVisible()
  await advanced.locator('summary').click()
  await expect(page.getByRole('button', { name: '先聊聊' })).toBeVisible()
  await page.getByRole('button', { name: '先聊聊' }).click()
  await expect(page.getByLabel('想聊什么？')).toBeVisible()
  // 聊天室不再让人选成员，也不在建房页解释请人规则。
  await expect(page.getByText('进房后主持人会按话题请 2–6 位；你可以静音或换个执行者。')).toHaveCount(0)
  await expect(page.getByLabel('甲的说话习惯')).toHaveCount(0)
  await page.getByRole('button', { name: '交给工作室' }).click()
  await expect(page.getByLabel('要做什么？')).toBeVisible()
  await expect(page.getByRole('button', { name: '开工', exact: true })).toBeDisabled()
  await page.getByLabel('要做什么？').fill('把启动说明补成新人能照着跑的一页')
  // 测试环境故意不接基座；没有可用模型时开工必须继续禁用，而不是等服务端拒绝。
  await expect(page.getByRole('button', { name: '开工', exact: true })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // 聊天发言行直接显示立场，不靠名字猜谁在提议、谁在质疑。
  await expect(page.locator('.crew-speaker-stance', { hasText: '提议' }).first()).toBeVisible()
  await expect(page.locator('.crew-speaker-stance', { hasText: '质疑' }).first()).toBeVisible()
  const conclusion = page.locator('.crew-conclusion-wrap').first()
  await conclusion.hover()
  const copy = page.getByRole('button', { name: '复制结论' }).first()
  await expect(copy).toBeVisible()
  // 动作贴着结论卡右侧，不在正文下方居中展开。
  const copyBox = await copy.boundingBox()
  const conclusionBox = await conclusion.boundingBox()
  expect(copyBox.x + copyBox.width).toBeGreaterThan(conclusionBox.x + conclusionBox.width - 40)

  const composer = page.getByRole('combobox', { name: '房间消息' })
  await expect(composer).toHaveAttribute('placeholder', '示例房间不接模型 · 已停在结论')
  await composer.fill('继续讨论一轮')
  await composer.press('Enter')
  await expect(page.getByText('继续讨论一轮').last()).toBeVisible()
  await expect(composer).toHaveValue('')

  await page.locator('.crew-conclusion-wrap').hover()
  await page.getByRole('button', { name: '转成工作室' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('工作文件夹').first()).toBeVisible()
  await page.keyboard.press('Escape')

  const state = await (await request.get('/api/state')).json()
  const id = state.rooms.find(room => room.demo === true && room.roomType === 'chat')?.id
  expect(id).toBeTruthy()
  expect((await request.post(`/api/rooms/${id}/archive`, { data: { archived: true } })).ok()).toBe(true)
  await page.reload()
  // 归档默认折叠；要恢复就先把它展开。
  await page.locator('.crew-side-group-toggle').click()
  // 行内的“⋯”只在悬停或键盘聚焦时出现；先让行进入悬停态。
  await page.getByRole('button', { name: /示例：把「朏朏住在灵动岛上」.*已归档/ }).hover()
  await page.getByRole('button', { name: /管理 示例：把「朏朏住在灵动岛上」/ }).click()
  await page.getByRole('menuitem', { name: '取消归档' }).click()
  await expect(page.getByText(/示例：把「朏朏住在灵动岛上」/).first()).toBeVisible()
})

test('opening a detail keeps the reading position', async ({ page, request }) => {
  expect((await request.post('/api/rooms/sample')).ok()).toBe(true)
  await page.goto('/')
  await page.getByRole('button', { name: /^示例：把《羽仙记》的结尾改得更看得见，已交付$/ }).click()

  const scroller = page.locator('.dsb-scroll')
  // 详情是卡上的普通折叠，不用先 hover 才出现。
  const summary = page.locator('.studio-delivery-details > summary')
  await expect(summary).toBeVisible()
  // 不同平台的字体和行高不同；先把摘要滚到视口中央，再量展开前后的滚动位置，
  // 否则点击本身会把摘要带进视口，测到的不是“展开改变了阅读位置”。
  await summary.evaluate(node => node.scrollIntoView({ block: 'center' }))
  await page.waitForTimeout(50)
  const scrollBefore = await scroller.evaluate(node => node.scrollTop)
  await summary.click()
  const scrollAfter = await scroller.evaluate(node => node.scrollTop)
  expect(scrollAfter).toBe(scrollBefore)
})

test('expanding the delivery details keeps the reading position', async ({ page, request }) => {
  expect((await request.post('/api/rooms/sample')).ok()).toBe(true)
  await page.goto('/')
  await page.getByRole('button', { name: /^示例：把《羽仙记》的结尾改得更看得见，已交付$/ }).click()

  const scroller = page.locator('.dsb-scroll')
  const details = page.locator('.studio-delivery-details')
  await details.evaluate(node => node.scrollIntoView({ block: 'center' }))
  await page.waitForTimeout(50)
  const before = await details.boundingBox()
  const scrollBefore = await scroller.evaluate(node => node.scrollTop)
  await page.locator('.studio-delivery-details > summary').click()
  await page.waitForTimeout(120)
  const after = await details.boundingBox()
  const scrollAfter = await scroller.evaluate(node => node.scrollTop)
  expect(scrollAfter).toBe(scrollBefore)
  expect(Math.abs(after.y - before.y)).toBeLessThan(1)
})

test('a sample result does not offer 接着做', async ({ page, request }) => {
  expect((await request.post('/api/rooms/sample')).ok()).toBe(true)
  await page.goto('/')
  await page.getByRole('button', { name: /^示例：把《羽仙记》的结尾改得更看得见，已交付$/ }).click()
  await expect(page.locator('.studio-result')).toBeVisible()
  await expect(page.getByRole('button', { name: '接着做' })).toHaveCount(0)
})

test('a narrow dark window still renders the room without horizontal overflow', async ({ page, request }) => {
  expect((await request.post('/api/rooms/sample')).ok()).toBe(true)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  await page.getByRole('button', { name: /^示例：把《羽仙记》的结尾改得更看得见，已交付$/ }).click()
  await expect(page.locator('.studio-delivery-name')).toBeVisible()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow).toBeLessThanOrEqual(1)
})

test('Cmd+K searches room actions in one place', async ({ page, request }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  expect((await request.post('/api/rooms/sample')).ok()).toBe(true)
  await page.goto('/')
  await page.getByRole('button', { name: /^示例：把《羽仙记》的结尾改得更看得见，已交付$/ }).click()
  await expect(page.locator('.studio-delivery-name')).toBeVisible()

  await page.getByRole('button', { name: '动作', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '动作' })
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  await page.keyboard.press('Control+k')
  await expect(dialog).toBeVisible()
  const search = page.getByRole('combobox', { name: '搜索动作' })
  await expect(search).toHaveAttribute('aria-expanded', 'true')
  await search.fill('复制')
  await expect(page.getByRole('option', { name: /复制结果/ })).toHaveAttribute('aria-selected', 'true')
  await expect(search).toHaveAttribute('aria-activedescendant', /^crew-command-option-\d+$/)
  await page.getByRole('option', { name: /复制结果/ }).click()
  await expect(dialog.getByRole('status')).toHaveText('已复制')
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  expect(copied.trim().length).toBeGreaterThan(0)
  await search.fill('没有这个动作')
  await expect(page.getByText('没有匹配的动作')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('a narrow window keeps preview and boundary above the composer, not in a dialog', async ({ page, request }) => {
  expect((await request.post('/api/rooms/sample')).ok()).toBe(true)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.getByRole('button', { name: /^示例：把《羽仙记》的结尾改得更看得见，已交付$/ }).click()
  await expect(page.locator('.studio-delivery-name')).toBeVisible()

  const dock = page.locator('.studio-context-dock')
  await expect(dock).toBeVisible()
  await expect(page.locator('.crew-overlay')).toHaveCount(0)
  await page.locator('.studio-context-preview > summary').click()
  await expect(dock.locator('.studio-context-preview .studio-context-body')).toBeVisible()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow).toBeLessThanOrEqual(1)
})

test('a delivered room has one send action and no extra round menu', async ({ page, request }) => {
  expect((await request.post('/api/rooms/sample')).ok()).toBe(true)
  await page.goto('/')
  await page.getByRole('button', { name: /^示例：把《羽仙记》的结尾改得更看得见，已交付$/ }).click()

  await page.getByRole('combobox', { name: '房间消息' }).fill('再改一版')
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
  await expect(page.getByRole('button', { name: '更多提交方式' })).toHaveCount(0)
  await expect(page.getByRole('menuitem')).toHaveCount(0)
})
