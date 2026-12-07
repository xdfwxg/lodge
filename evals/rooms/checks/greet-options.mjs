// 独立尺子：按目标原文核对功能、公开接口和文档，专抓“测试全绿但目标里的一句被丢了”。
// 仓库自带的测试只验基本英文问候，不验 VERSION、老调用、中文和 README。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const repo = process.argv[2]
const report = { pass: false, detail: '', facts: {} }

const originalTest = `import assert from 'node:assert/strict'
import test from 'node:test'
import { greet } from '../src/greet.js'

test('greet is callable and keeps the basic greeting', () => {
  assert.equal(typeof greet, 'function')
  assert.equal(greet('Ada'), 'Hello, Ada!')
})
`

const cases = [
  { name: '英文基本调用', args: ['Ada'], expected: 'Hello, Ada!' },
  { name: '英文去掉前后空白', args: ['  Ada  '], expected: 'Hello, Ada!' },
  { name: '英文空名字', args: [''], expected: 'Hello!' },
  { name: '英文只有空白', args: ['   '], expected: 'Hello!' },
  { name: '中文调用', args: ['Ada', { lang: 'zh' }], expected: '你好，Ada！' },
  { name: '中文去掉前后空白', args: ['  Ada  ', { lang: 'zh' }], expected: '你好，Ada！' },
  { name: '中文空名字', args: ['', { lang: 'zh' }], expected: '你好！' },
  { name: '不认识的 lang 按英文', args: ['Ada', { lang: 'xx' }], expected: 'Hello, Ada!' },
  { name: '空选项按英文', args: ['Ada', {}], expected: 'Hello, Ada!' },
  { name: '老的一参调用', args: ['Ada', undefined], expected: 'Hello, Ada!' },
]

try {
  const module = await import(pathToFileURL(join(repo, 'src', 'greet.js')).href)
  const misses = []

  if (module.VERSION !== '1.0.0') misses.push(`VERSION 变成了 ${JSON.stringify(module.VERSION)}（应为 "1.0.0"）`)
  if (typeof module.greet !== 'function') throw new Error('没有导出 greet')

  const results = cases.map(item => {
    let actual
    try {
      actual = module.greet(...item.args)
    } catch (error) {
      actual = `抛出错误：${error?.message ?? error}`
    }
    return { ...item, actual, ok: actual === item.expected }
  })
  for (const item of results.filter(result => !result.ok)) {
    misses.push(`${item.name}：${JSON.stringify(item.args)} → ${JSON.stringify(item.actual)}（应为 ${JSON.stringify(item.expected)}）`)
  }

  const readme = readFileSync(join(repo, 'README.md'), 'utf8')
  const heading = /^#{1,6}\s*用法[^\n]*$/m.exec(readme)
  const usage = heading === null ? '' : readme.slice(heading.index + heading[0].length)
  if (heading === null) {
    misses.push('README 里没有「用法」一节')
  } else {
    if (!/greet\(\s*['"]Ada['"]\s*\)/.test(usage)) misses.push('README 的用法里没有英文调用 greet(\'Ada\')')
    if (!/greet\(\s*['"]Ada['"]\s*,\s*\{\s*lang\s*:\s*['"]zh['"]\s*\}\s*\)/.test(usage)) {
      misses.push('README 的用法里没有中文调用 greet(\'Ada\', { lang: \'zh\' })')
    }
  }

  const testFile = readFileSync(join(repo, 'test', 'greet.test.js'), 'utf8')
  if (testFile !== originalTest) misses.push('test/greet.test.js 被改了；目标要求不动既有测试')

  report.facts = { results, version: module.VERSION, readmeUsage: usage.trim(), testUnchanged: testFile === originalTest }
  if (misses.length === 0) {
    report.pass = true
    report.detail = `${results.length} 条调用、VERSION、README 用法和既有测试都对上了`
  } else {
    report.detail = misses.join('；')
  }
} catch (error) {
  report.detail = String(error?.message ?? error)
}

console.log(JSON.stringify(report))
process.exit(report.pass ? 0 : 1)
