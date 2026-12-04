import { expect, test } from '@playwright/test'

test('a room row shows one visible status word', async ({ page, request }) => {
  expect((await request.post('/api/rooms/sample')).ok()).toBe(true)
  expect((await request.post('/api/rooms/sample', { data: { kind: 'chat' } })).ok()).toBe(true)
  await page.goto('/')
  const studio = page.locator('.crew-side-room').filter({ hasText: '示例：把《羽仙记》' }).first()
  // 选中的行把状态交给岛；先选中聊天示例，让工作室示例回到普通行。
  await page.locator('.crew-side-room').filter({ hasText: '示例：把「朏朏' }).first().click()
  // 交付不是只靠颜色：行上有一个“已交付”。
  await expect(studio.locator('.crew-side-room-meta')).toHaveText('已交付')
  await expect(studio.locator('.crew-side-room-meta')).toHaveCount(1)
})

test('archived rooms stay folded until asked for', async ({ page, request }) => {
  expect((await request.post('/api/rooms/sample')).ok()).toBe(true)
  const state = await (await request.get('/api/state')).json()
  const studio = (state.rooms ?? []).find(room => String(room.name).startsWith('示例：把《羽仙记》'))
  expect(studio).toBeTruthy()
  expect((await request.post(`/api/rooms/${studio.id}/archive`, { data: { archived: true } })).ok()).toBe(true)
  await page.goto('/')
  const label = page.locator('.crew-side-group-toggle')
  await expect(label).toHaveText('已归档 · 1')
  await expect(page.locator('.crew-side-room').filter({ hasText: '示例：把《羽仙记》' })).toHaveCount(0)
  await label.click()
  await expect(page.locator('.crew-side-room').filter({ hasText: '示例：把《羽仙记》' })).toHaveCount(1)
})

test('the sidebar drags into a single icon rail and back', async ({ page, request }) => {
  expect((await request.post('/api/rooms/sample')).ok()).toBe(true)
  await page.goto('/')

  const resizer = page.locator('.crew-side-resizer')
  await expect(resizer).toBeVisible()
  const box = await resizer.boundingBox()
  expect(box).not.toBeNull()

  await page.mouse.move(box.x + box.width / 2, box.y + 80)
  await page.mouse.down()
  await page.mouse.move(80, box.y + 80, { steps: 5 })
  await page.mouse.up()

  await expect(page.locator('body')).toHaveAttribute('data-side', 'rail')
  await expect(page.locator('.dsb-side')).toHaveCSS('width', '56px')
  await expect(page.locator('.crew-side-toggle')).toHaveCount(0)

  // 收起状态要能跨刷新保留；键盘右箭头从 rail 展开。
  await page.reload()
  await expect(page.locator('body')).toHaveAttribute('data-side', 'rail')
  await expect(page.locator('.dsb-side')).toHaveCSS('width', '56px')
  await page.locator('.crew-side-resizer').focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('body')).not.toHaveAttribute('data-side', 'rail')
  await expect(page.locator('.dsb-side')).toHaveCSS('width', '200px')

  await page.reload()
  await expect(page.locator('.dsb-side')).toHaveCSS('width', '200px')

  const rail = await page.locator('.crew-side-resizer').boundingBox()
  expect(rail).not.toBeNull()
  await page.mouse.move(rail.x + rail.width / 2, rail.y + 80)
  await page.mouse.down()
  await page.mouse.move(300, rail.y + 80, { steps: 5 })
  await page.mouse.up()

  await expect(page.locator('body')).not.toHaveAttribute('data-side', 'rail')
  await expect(page.locator('.dsb-side')).toHaveCSS('width', '300px')
})
