import { expect, test } from '@playwright/test'

// 本机证明的入口和诚实的空状态：E2E 不接真基座，必须说“没检查过”，不能假装全绿。
test('the room menu opens this machine’s protections and tells the truth', async ({ page, request }) => {
  expect((await request.post('/api/rooms/sample', { data: { kind: 'studio' } })).ok()).toBe(true)
  await page.goto('/')

  const row = page.locator('.crew-side-row').filter({ hasText: '示例：把《羽仙记》的结尾改得更看得见' }).first()
  await row.getByRole('button', { name: /^管理/ }).click()
  await page.getByRole('menuitem', { name: '检查这台机器的沙箱' }).click()

  const dialog = page.getByRole('dialog', { name: '这台机器的保护' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('这台机器的保护还没检查过。')).toBeVisible()
  await dialog.getByRole('button', { name: '知道了' }).click()
  await expect(dialog).toHaveCount(0)
})
