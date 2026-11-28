import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { EngineLogin } from './engine-login.js'
import { engineBlockReason, engineReadiness, engineReady } from '../../shared/engine-readiness.js'

const engine = (id, overrides = {}) => ({
  id,
  name: id,
  available: true,
  authenticated: true,
  capabilities: { approvalReview: true, tools: true, contracts: true },
  ...overrides,
})

test('no engines means the room cannot start', () => {
  assert.equal(engineReadiness([]).canStart, false)
  assert.equal(engineReadiness(undefined).canStart, false)
})

test('a studio-ready engine needs login, tools and a way to hand back', () => {
  const readiness = engineReadiness([
    engine('claude', { authenticated: false, login: { args: ['auth', 'login'] } }),
    engine('pi', { capabilities: { approvalReview: false, tools: true, contracts: false } }),
  ], { requireActing: true })
  assert.equal(readiness.canStart, false)
  assert.deepEqual(readiness.loginTargets.map(item => item.id), ['claude'])
  assert.deepEqual(readiness.noActing.map(item => item.id), ['pi'])
  assert.equal(engineReady(readiness.installed[1], { requireActing: true }), false)
  // 审批卡不是入场券：有工具、交得回的引擎就够开工，哪怕它不会先问你。
  const noCards = engine('pi', { capabilities: { approvalReview: false, tools: true, contracts: true } })
  assert.equal(engineReady(noCards, { requireActing: true }), true)
})

test('a chat room can use a logged-in engine without tools', () => {
  const readiness = engineReadiness([engine('pi', { capabilities: { approvalReview: false, tools: false, contracts: false } })])
  assert.equal(readiness.canStart, true)
  assert.equal(engineReady(readiness.installed[0]), true)
})

test('an engine with no configured model is not ready', () => {
  const noModel = engine('pi', { models: { default: '', options: [] } })
  const readiness = engineReadiness([noModel])
  assert.equal(readiness.canStart, false)
  assert.deepEqual(readiness.noModels.map(item => item.id), ['pi'])
  assert.equal(engineBlockReason(noModel), '没有配置模型')
})

test('no installed engine still offers a refresh', () => {
  const html = renderToStaticMarkup(h(EngineLogin, {
    readiness: engineReadiness([]),
    onRefresh: () => {},
  }))
  assert.match(html, /刷新/)
})

test('the login row offers a terminal and a manual refresh', () => {
  const readiness = engineReadiness([
    engine('claude', { authenticated: false, login: { args: ['auth', 'login'] } }),
    engine('pi', { authenticated: false }),
  ], { requireApproval: true })
  const html = renderToStaticMarkup(h(EngineLogin, {
    readiness,
    onLogin: () => {},
    onRefresh: () => {},
  }))
  assert.match(html, /登录 claude/)
  assert.match(html, /刷新/)
  assert.match(html, /先登录 pi/)
})
