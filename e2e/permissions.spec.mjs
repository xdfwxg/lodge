import { expect, test } from '@playwright/test'

// 示例工作室是本地演示房，不需要真基座；这里只验证权限入口、等级和默认值。
test('the room permission dialog asks one question: how much rope', async ({ page, request }) => {
  expect((await request.post('/api/rooms/sample', { data: { kind: 'studio' } })).ok()).toBe(true)
  await page.goto('/')

  // 全套跑时旁边还有示例聊天房；按示例工作室的名字找行，不拿“第一行”。
  const row = page.locator('.crew-side-row').filter({ hasText: '示例：把《羽仙记》的结尾改得更看得见' }).first()
  await row.getByRole('button', { name: /^管理/ }).click()
  await page.getByRole('menuitem', { name: '权限…' }).click()

  const dialog = page.getByRole('dialog', { name: '房间权限' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('heading', { name: '权限' })).toBeVisible()
  // 一个决定：三个等级 + 自定义；默认标准，和以前的默认一致。
  const level = dialog.getByRole('group', { name: '权限' })
  await expect(level.getByRole('button', { name: '标准' })).toHaveAttribute('aria-pressed', 'true')
  await expect(level.getByRole('button', { name: '放手' })).toHaveAttribute('aria-pressed', 'false')
  await expect(dialog.getByText('直接改工作副本；能上允许的网站；外部动作先问你。')).toBeVisible()

  // 示例房的成员不是 pi，“最稳”（只连模型）落不下去，所以必须禁用而不是假装可选。
  await expect(level.getByRole('button', { name: '最稳' })).toBeDisabled()

  // 自定义才把三项单独摆出来；换一档再取消，不改房间。
  await level.getByRole('button', { name: '自定义' }).click()
  const files = dialog.getByRole('group', { name: '改文件' })
  await expect(files.getByRole('button', { name: '允许' })).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.getByRole('button', { name: '允许上网' })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog).toHaveCount(0)
})
