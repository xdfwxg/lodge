// SSE 回放：用一次真实事件流复现“加载时成串推送 → React update depth”。
// 夹具在 .data/fixtures/sse.json（本地、不入库）：没有就先拍一份，见下面的 skip 说明。
import { existsSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { serve } from '../scripts/sse-fixture.mjs'

const fixture = process.env.LODGE_SSE_FIXTURE ?? '.data/fixtures/sse.json'

test('a replayed burst does not throw React update-depth', async ({ page }) => {
  test.skip(!existsSync(fixture), `没有夹具；先运行 node scripts/sse-fixture.mjs capture 拍一份到 ${fixture}`)
  const { server, url, frames } = await serve({ fixture, port: 8792 })
  const errors = []
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text())
  })
  try {
    await page.goto(url, { waitUntil: 'load' })
    // 让重放、首屏渲染和随后的更新都跑完。
    await page.waitForTimeout(4000)
    const depth = errors.filter(text => text.includes('Maximum update depth'))
    expect(depth, `重放 ${frames} 帧后出现 ${depth.length} 条 update-depth`).toEqual([])
  } finally {
    // SSE 连接不会自己结束：先断开所有连接，再等监听关闭，否则 close 永远回调不了。
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
})
