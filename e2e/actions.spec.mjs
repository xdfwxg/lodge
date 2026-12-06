import { expect, test } from '@playwright/test'

// 示例房本身是 demo，也没有文件引用；e2e 在响应上补两条测试事实，不改服务端数据。
const FILE_MESSAGE = {
  id: 'e2e-file-message',
  kind: 'chat',
  authorId: 'executor',
  text: '改了 `hello.txt`，只动结尾。',
  ts: Date.now(),
  seq: 9999,
  meta: {},
}

const patchRoom = room => (room?.id === 'room-sample'
  ? {
    ...room,
    demo: false,
    messages: [...(room.messages ?? []), FILE_MESSAGE],
  }
  : room)

const patchRooms = body => ({
  ...body,
  rooms: (body.rooms ?? []).map(patchRoom),
})

const fulfillJson = async (route, body) => {
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(body),
  })
}

test.beforeEach(async ({ page, request }) => {
  expect((await request.post('/api/rooms/sample')).ok()).toBe(true)
  await page.route('**/api/state*', async route => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    await fulfillJson(route, patchRooms(await response.json()))
  })
  await page.route(/\/api\/rooms\/room-sample$/, async route => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    const body = await response.json()
    await fulfillJson(route, { ...body, room: patchRoom(body.room) })
  })
  await page.goto('/')
  await page.getByRole('button', { name: /^示例：把《羽仙记》的结尾改得更看得见，已交付$/ }).click()
  await expect(page.locator('.studio-delivery-name')).toBeVisible()
})

test('the action panel opens a file reference', async ({ page }) => {
  let opened = null
  await page.route('**/api/system/open-path', async route => {
    opened = JSON.parse(route.request().postData() ?? '{}')
    await fulfillJson(route, {})
  })

  await page.getByRole('button', { name: '动作', exact: true }).click()
  const search = page.getByRole('combobox', { name: '搜索动作' })
  await search.fill('hello.txt')
  const option = page.getByRole('option', { name: /^hello\.txt 打开文件$/ })
  await expect(option).toBeVisible()
  await option.click()
  await expect.poll(() => opened?.path).toBe('hello.txt')
})

test('the action panel opens the rewind note instead of rewinding silently', async ({ page }) => {
  await page.getByRole('button', { name: '动作', exact: true }).click()
  const search = page.getByRole('combobox', { name: '搜索动作' })
  await search.fill('退回')
  const option = page.getByRole('option', { name: /退回重做/ })
  await expect(option).toBeVisible()
  await option.click()

  const form = page.locator('.studio-delivery-rewind-form')
  await expect(form).toBeVisible()
  await expect(form.getByRole('textbox', { name: '要改什么' })).toBeFocused()
})
