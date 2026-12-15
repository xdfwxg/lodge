import assert from 'node:assert/strict'
import { createElement as h } from 'react'
import test from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { copyIssueOf } from '../../../shared/product-copy.js'
import { SandboxCheckDialog, sandboxCheckOf } from './sandbox-check-dialog.js'

// 弹层在渲染期记下触发元素；SSR 测试给一个最小 document，不跑 effect。
globalThis.document = globalThis.document ?? { activeElement: null, body: null, addEventListener() {}, removeEventListener() {} }
globalThis.HTMLElement = globalThis.HTMLElement ?? class {}
globalThis.Node = globalThis.Node ?? class {}

const report = (capabilities, at = Date.UTC(2026, 11, 1, 6, 30)) => ({
  backend: 'seatbelt',
  at,
  profiles: { standard: { capabilities: {}, gaps: [] }, strict: { capabilities, gaps: [] } },
})
const runtimeOf = capabilities => ({ ok: true, capabilities: capabilities === null ? null : report(capabilities), sandboxBackend: 'seatbelt' })
const render = runtime => renderToStaticMarkup(h(SandboxCheckDialog, { runtime, onClose: () => {} }))
const visible = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

test('the machine check lists every protection and its state', () => {
  const text = visible(render(runtimeOf({
    'write-boundary': { label: '只能写工作副本', state: 'granted' },
    'local-listen': { label: '本机端口不开放', state: 'degraded' },
    'strict-read-isolation': { label: '仓库外读不到', state: 'unsupported' },
  })))
  assert.match(text, /这台机器的保护/)
  assert.match(text, /2 项保护不完整。/)
  assert.match(text, /只能写工作副本/)
  assert.match(text, /本机端口不开放/)
  assert.match(text, /仓库外读不到/)
  assert.match(text, /有折扣/)
  assert.match(text, /做不到/)
  assert.match(text, /检查时间：/)
  assert.match(text, /房间里的每一步都以这份检查为准/)
  assert.equal(copyIssueOf(text), null)
})

test('all granted reads as all granted', () => {
  const text = visible(render(runtimeOf({
    'write-boundary': { label: '只能写工作副本', state: 'granted' },
    'egress': { label: '上网只走允许的网站', state: 'granted' },
  })))
  assert.match(text, /2 项保护都有。/)
  assert.equal(copyIssueOf(text), null)
})

test('without a report the dialog says so instead of pretending', () => {
  const text = visible(render(runtimeOf(null)))
  assert.match(text, /这台机器的保护还没检查过。/)
  assert.match(text, /检查结果出来后会列在这里/)
  assert.doesNotMatch(text, /项保护/)
  assert.equal(copyIssueOf(text), null)
})

test('the checker reads the platform default profile reported by the base', () => {
  const runtime = {
    ok: true,
    sandboxBackend: 'windows',
    sandboxProfile: 'standard',
    capabilities: {
      backend: 'windows',
      profiles: {
        standard: { capabilities: { 'write-boundary': { label: '只能写工作副本', state: 'granted' } }, gaps: [] },
        strict: { capabilities: {}, gaps: [] },
      },
    },
  }
  const check = sandboxCheckOf(runtime)
  assert.equal(check.checked, true)
  assert.deepEqual(check.rows, [{ id: 'write-boundary', label: '只能写工作副本', state: 'granted' }])
})

test('the checker reads only the strict profile and keeps unknown states honest', () => {
  const check = sandboxCheckOf(runtimeOf({ 'write-boundary': { label: '只能写工作副本', state: 'weird' } }))
  assert.equal(check.checked, true)
  assert.deepEqual(check.rows, [{ id: 'write-boundary', label: '只能写工作副本', state: 'unsupported' }])
  assert.equal(sandboxCheckOf({ ok: false }).checked, false)
})
