import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { BodySwapDialog } from './body-swap-dialog.js'

// The dialog is client-only; give the render pass the few globals useOverlay reads.
globalThis.HTMLElement ??= class {}
globalThis.Node ??= class {}
globalThis.document ??= { activeElement: null, body: null }

const member = {
  id: 'worker-1',
  name: '阿青',
  role: 'worker',
  roleKind: 'executor',
  body: { engine: 'claude', model: 'x' },
  permissions: { read: true, exec: true, write: true },
}

const render = over => renderToStaticMarkup(h(BodySwapDialog, {
  member,
  engines: [],
  onCancel: () => {},
  onConfirm: () => {},
  onRefresh: () => {},
  ...over,
}))

test('every member only gets the robot picker', () => {
  const html = render()
  assert.match(html, /<b>阿青<\/b>/)
  assert.doesNotMatch(html, /换个/)
  assert.doesNotMatch(html, /换好/)
  assert.match(html, /完成/)
  assert.match(html, /disabled/)
  assert.doesNotMatch(html, /性格/)
  assert.doesNotMatch(html, /移出房间/)
  assert.doesNotMatch(html, /模型与能力/)
})

test('the member card says what this session may use', () => {
  assert.match(render(), /这一轮能用：读文件、写文件、跑命令/)
  const readOnly = render({ member: { ...member, permissions: { read: true, exec: false, write: false } } })
  assert.match(readOnly, /这一轮能用：读文件/)
  assert.doesNotMatch(readOnly, /跑命令/)
})

test('a chat member can still be removed from the same dialog', () => {
  const html = render({ canRemove: true, onRemove: () => {} })
  assert.match(html, /移出房间/)
  assert.doesNotMatch(html, /性格/)
  assert.doesNotMatch(html, /模型与能力/)
})

test('a chat participant gets the same robot picker', () => {
  const html = render({ member: { ...member, role: 'worker', roleKind: 'participant', name: '小林' } })
  assert.match(html, /<b>小林<\/b>/)
  assert.doesNotMatch(html, /执行者|规划师|验收员/)
})

test('a verifier can pick Codex even though it has its own control plane', () => {
  const verifier = { ...member, role: 'verifier', roleKind: 'verifier', body: { engine: 'claude', model: 'x' } }
  const codex = {
    id: 'codex',
    name: 'Codex CLI',
    available: true,
    state: 'ready',
    authenticated: true,
    capabilities: { tools: true, contracts: true, controlHosts: ['chatgpt.com', 'ab.chatgpt.com'] },
  }
  const html = render({ member: verifier, engines: [codex] })
  assert.match(html, /<option value="codex">Codex CLI<\/option>/)
  assert.doesNotMatch(html, /验收员只连模型/)
})
