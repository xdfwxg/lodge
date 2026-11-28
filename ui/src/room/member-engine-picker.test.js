import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemberEnginePicker } from './member-engine-picker.js'

const render = ({ approvalReview, contracts = true, tools = true, authenticated, requireActingGate = true, permissions = { exec: true } } = {}) => (
  renderToStaticMarkup(h(MemberEnginePicker, {
    members: [{ role: 'worker', name: '执行官', permissions }],
    choices: [{ engine: 'pi', model: '' }],
    setChoices: () => {},
    requireApprovalGate: requireActingGate,
    engines: [{
      id: 'pi',
      name: 'Pi',
      available: true,
      engine: 'pi',
      login: { args: ['auth', 'login'] },
      models: { default: 'deepseek-flash', options: [{ id: 'deepseek-flash' }] },
      ...(authenticated === undefined ? {} : { authenticated }),
      capabilities: { approvalReview, tools, contracts },
    }],
  }))
)

test('an exec member cannot pick a model that cannot hand a result back', () => {
  const html = render({ contracts: false })
  assert.match(html, /不能执行/)
  assert.match(html, /交不回结果/)
  assert.ok(html.includes('disabled'), 'the option should be disabled')
})

test('a model that can act and submit stays selectable without approval cards', () => {
  const html = render({ approvalReview: false, contracts: true, tools: true })
  assert.doesNotMatch(html, /交不回结果/)
  assert.doesNotMatch(html, /不能执行/)
})

test('a logged-out service is not selectable', () => {
  const html = render({ approvalReview: true, authenticated: false })
  assert.match(html, /未登录/)
  assert.ok(html.includes('disabled'))
})

test('rooms without exec work still allow the same model', () => {
  const html = render({ contracts: false, requireActingGate: false })
  assert.doesNotMatch(html, /不能用来执行/)
})

test('chat members get one optional speaking-habit line', () => {
  const html = renderToStaticMarkup(h(MemberEnginePicker, {
    members: [{ role: 'worker', name: '甲', voice: '先问代价。' }],
    choices: [{ engine: '', model: '', voice: '先问代价，再问能不能落地。' }],
    setChoices: () => {},
    allowVoice: true,
  }))
  assert.match(html, /crew-member-voice/)
  assert.match(html, /value="先问代价，再问能不能落地。"/)
  assert.match(html, /说话习惯/)
  assert.match(html, /maxLength="30"/)
})
