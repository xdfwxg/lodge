import { expect, test } from '@playwright/test'

// Apple HIG 里能机械判的三条：命中区域、键盘焦点可见、减少动态效果。
// 判不了的（层级、间距、主操作）留给视觉基线和人工评审，不在这里假装有标准。

const openNewRoom = async page => {
  await page.goto('/')
  await page.getByRole('button', { name: '新建房间' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  return dialog
}

test('every control in the new room dialog is at least a 24px target', async ({ page }) => {
  const dialog = await openNewRoom(page)
  const undersized = await dialog.evaluate(root => [...root.querySelectorAll('button, input, textarea, select, summary, [role=button]')]
    // 原生勾选框本身只有 13px，点得到的是它外面的 label；按 label 的框量才是真实命中区域。
    .map(element => (element.matches('input[type=checkbox], input[type=radio]')
      ? element.closest('label') ?? element
      : element))
    .filter(element => {
      const style = getComputedStyle(element)
      const box = element.getBoundingClientRect()
      return style.visibility !== 'hidden' && style.display !== 'none' &&
        box.width > 0 && box.height > 0 && (box.width < 24 || box.height < 24)
    })
    .map(element => {
      const box = element.getBoundingClientRect()
      const name = element.getAttribute('aria-label') ?? element.getAttribute('title') ?? element.textContent?.trim().slice(0, 20) ?? ''
      return `${element.tagName.toLowerCase()}${name === '' ? '' : `(${name})`}: ${Math.round(box.width)}×${Math.round(box.height)}`
    }))
  expect(undersized).toEqual([])
})

test('keyboard focus in the new room dialog is visible', async ({ page }) => {
  const dialog = await openNewRoom(page)
  const focused = await dialog.evaluate(root => {
    const active = document.activeElement
    if (active === null || !root.contains(active)) return null
    const style = getComputedStyle(active)
    return {
      tag: active.tagName,
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      boxShadow: style.boxShadow,
    }
  })
  expect(focused).not.toBeNull()
  const hasRing = (focused.outlineStyle !== 'none' && Number.parseFloat(focused.outlineWidth) > 0) ||
    (focused.boxShadow !== 'none' && focused.boxShadow !== '')
  expect(hasRing, `focused element: ${focused.tag} outline=${focused.outlineStyle} ${focused.outlineWidth} shadow=${focused.boxShadow}`).toBe(true)
})

test('reduced motion stops the island animations', async ({ page, request }) => {
  expect((await request.post('/api/rooms/sample')).ok()).toBe(true)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await page.locator('.crew-side-room[title^="示例：把《羽仙记》的结尾改得更看得见"]').click()
  await expect(page.locator('.crew-island-done-title')).toHaveText('已交付')
  await page.locator('.crew-island-done-wrap').click()
  await expect(page.locator('.bt-goal-panel')).toBeVisible()
  const running = await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const root = document.querySelector('.bt-island')
    const panel = document.querySelector('.bt-goal-panel')
    if (root === null) return ['no island']
    return document.getAnimations()
      .filter(animation => {
        const target = animation.effect?.target
        const timing = animation.effect?.getComputedTiming()
        const inside = target instanceof Element && (root.contains(target) || panel?.contains(target) === true)
        // 减少动态效果的实现把过渡压成 .01ms 的瞬间，不是动画；只抓真正还会跑的那一档。
        return inside && Number(timing?.duration) > 1 && timing?.iterations !== 0
      })
      .map(animation => animation.animationName ?? animation.constructor.name)
  })
  expect(running).toEqual([])
})
