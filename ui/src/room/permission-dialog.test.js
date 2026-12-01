import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { copyIssueOf } from '../../../shared/product-copy.js'
import { PermissionDialog } from './permission-dialog.js'

// 弹层在渲染期记下触发元素；SSR 测试给一个最小 document，不跑 effect。
globalThis.document = globalThis.document ?? { activeElement: null, body: null, addEventListener() {}, removeEventListener() {} }
globalThis.HTMLElement = globalThis.HTMLElement ?? class {}
globalThis.Node = globalThis.Node ?? class {}

const render = room => renderToStaticMarkup(h(PermissionDialog, {
  room,
  onSave: () => {},
  onClose: () => {},
}))
const visible = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

test('a studio room asks one question: how much rope, not three toggles', () => {
  const html = render({ roomType: 'studio', members: [] })
  const text = visible(html)
  assert.match(text, /权限/)
  for (const name of ['最稳', '标准', '放手', '自定义']) assert.match(text, new RegExp(name))
  assert.match(text, /直接改工作副本；能上允许的网站；外部动作先问你。/)
  assert.doesNotMatch(text, /改文件/, '选了等级就不再把三项单独摆出来')
  assert.equal(copyIssueOf(text), null)
})

test('a room whose policy was tuned by hand opens as custom, with the three choices', () => {
  const html = render({ roomType: 'studio', policy: { files: 'direct', network: 'model', external: 'ask' }, members: [] })
  const text = visible(html)
  assert.match(text, /自定义/)
  assert.match(text, /改文件/)
  assert.match(text, /上网/)
  assert.match(text, /外部动作/)
  assert.equal(copyIssueOf(text), null)
})

test('a chat room only has the network choice', () => {
  const text = visible(render({ roomType: 'chat', members: [] }))
  assert.match(text, /上网/)
  assert.doesNotMatch(text, /最稳/)
  assert.doesNotMatch(text, /改文件/)
  assert.doesNotMatch(text, /外部动作/)
  assert.equal(copyIssueOf(text), null)
})

test('a member that cannot scope tools closes the model-only level, not just a row', () => {
  const html = render({
    roomType: 'studio',
    members: [{ id: 'm1', body: { capabilities: { scope: 'coarse' } } }],
  })
  assert.match(html, /<button[^>]*disabled[^>]*>最稳</, '最稳要求只连模型，这间房做不到')
})
