import assert from 'node:assert/strict'
import test from 'node:test'
import { errorSuffix, humanErrorText } from './error-text.js'

test('a business sentence in Chinese is shown as written', () => {
  assert.equal(humanErrorText('这一轮还在跑；先等它结束'), '这一轮还在跑；先等它结束')
  assert.equal(errorSuffix('这个成员没有这一步的分支'), '：这个成员没有这一步的分支')
})

test('a backend failure never reaches the screen as a raw line', () => {
  const raw = 'base 409 /api/groups/f2d0450e/messages: {"error":"这一轮还在跑；先等它结束"}'
  assert.equal(humanErrorText(raw), 'Lodge 没连上，稍后自动重试')
  assert.equal(errorSuffix(raw), '')
})

test('english-only failures fall back to one fixed sentence', () => {
  assert.equal(humanErrorText('fetch failed'), 'Lodge 没连上，稍后自动重试')
  assert.equal(humanErrorText(''), 'Lodge 没连上，稍后自动重试')
  assert.equal(errorSuffix('ECONNRESET'), '')
})

test('internal words are still rejected even when the sentence is Chinese', () => {
  assert.equal(humanErrorText('基座没有回应'), 'Lodge 没连上，稍后自动重试')
})

test('a human sentence naming an engine or the operating system is shown, not hidden', () => {
  assert.equal(
    humanErrorText('Windows 还没有严格档；把成员设置里的 profile 改回标准档。'),
    'Windows 还没有严格档；把成员设置里的 profile 改回标准档。',
  )
  assert.equal(humanErrorText('Codex 还没登录'), 'Codex 还没登录')
  assert.equal(errorSuffix('Windows 还没有严格档'), '：Windows 还没有严格档')
})
