import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { copyIssueOf } from '../../../../../shared/product-copy.js'
import { handoffText } from './handoff-text.js'

const samples = {
  dispatch: { names: '执行官、@验收员', stage: 2, title: '改标题' },
  review: { names: '验收员', stage: 2, title: '改标题' },
  allPassed: { names: '规划师' },
  passedNext: { names: '规划师', stage: 2, title: '改标题' },
  rework: { names: '执行官', stage: 2 },
  retry: { names: '执行官', stage: 2, title: '改标题' },
  plannerDecides: { names: '规划师', stage: 2 },
  missingCheck: { names: '规划师' },
  exampleMismatch: { names: '规划师' },
}

test('every handoff line speaks to people, not about the acceptance machine', () => {
  for (const [key, args] of Object.entries(samples)) {
    const text = handoffText[key](args)
    assert.ok(text.trim() !== '', key)
    assert.equal(copyIssueOf(text), null, `${key}: ${text}`)
  }
})

// 交接的那句话只在这里写；模块里再内联一条模板字符串，就是第二份说法。
test('handoff lines are written in one place', () => {
  const studio = fileURLToPath(new URL('..', import.meta.url))
  const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? walk(path) : [path]
  })
  const inline = walk(studio)
    .filter(file => file.endsWith('.js') && !file.endsWith('.test.js'))
    .flatMap(file => readFileSync(file, 'utf8').split('\n')
      .map((line, index) => ({ file, line: index + 1, text: line }))
      .filter(item => /message:\s*to\s*=>\s*`/.test(item.text)))
  assert.deepEqual(inline, [])
})

test('a delivery with no check watching a requirement asks for the check, not a rework', () => {
  assert.equal(handoffText.missingCheck({ names: '规划师' }), '@规划师 有几条要求没有检查盯着，去补上检查。')
  // 两份说法打架时只提交给能定的人，不替人判谁错。
  assert.equal(handoffText.exampleMismatch({ names: '规划师' }), '@规划师 例子和交付对不上，定一下改哪边。')
})

test('a step number is added once even when the title carries one', () => {
  assert.equal(
    handoffText.dispatch({ names: '执行官', stage: 1, title: '第 1 步：新建 hello.txt' }),
    '@执行官 第 1 步「新建 hello.txt」交给你。',
  )
  assert.equal(
    handoffText.review({ names: '验收员', stage: 2, title: '第 2 步：新建 tools/check.mjs 检查器' }),
    '@验收员 第 2 步「新建 tools/check.mjs 检查器」结果好了，请复核。',
  )
})

test('a self-check retry is not the same dispatch sentence again', () => {
  assert.equal(
    handoffText.retry({ names: '执行官', stage: 2, title: '改标题' }),
    '@执行官 第 2 步「改标题」自检没通过，按提示补一下。',
  )
  assert.notEqual(
    handoffText.retry({ names: '执行官', stage: 2, title: '改标题' }),
    handoffText.dispatch({ names: '执行官', stage: 2, title: '改标题' }),
  )
})
