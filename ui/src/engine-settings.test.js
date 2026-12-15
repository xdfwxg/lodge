import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { EngineSettings, agentEmptyTextOf, agentRowOf, agentRowsOf, autoCheckKindsOf, versionLabelOf } from './engine-settings.js'

test('the version line leaves out the name it sits next to', () => {
  assert.equal(versionLabelOf('2.1.311 (Claude Code)', 'Claude Code'), '2.1.311')
  assert.equal(versionLabelOf('codex-cli 0.172.0', 'Codex CLI'), '0.172.0')
  assert.equal(versionLabelOf('1.6.1', 'Pi'), '1.6.1')
  assert.equal(versionLabelOf('', 'Pi'), '')
  assert.equal(versionLabelOf(undefined, 'Pi'), '')
})

test('found agents read as usable without asking the user to check or connect them', () => {
  const ready = agentRowOf({ id: 'claude', name: 'Claude Code', state: 'available', available: true, authenticated: true })
  assert.equal(ready.state, '可用')
  assert.equal(ready.canLogin, false)
  const unknown = agentRowOf({ id: 'codex', name: 'Codex CLI', state: 'unknown', version: 'codex-cli 0.172.0' })
  assert.equal(unknown.state, '可用')
  assert.equal(unknown.version, '0.172.0')
  const loggedOut = agentRowOf({
    id: 'pi', name: 'Pi', state: 'available', available: true, authenticated: false,
    login: { args: ['login'] },
  })
  assert.equal(loggedOut.state, '登录失效')
  assert.equal(loggedOut.canLogin, true)
})

test('only installed agents with a driver reach the list; no undriven or missing agents', () => {
  const rows = agentRowsOf([
    { id: 'claude', name: 'Claude Code', state: 'available', available: true, authenticated: true },
    { id: 'gemini', name: 'Gemini CLI', state: 'unsupported', available: false },
    { id: 'missing', name: 'Missing', state: 'unavailable', available: false },
  ])
  assert.deepEqual(rows.map(row => row.id), ['claude'])
})

test('an unreachable base says so instead of "no agent"', () => {
  assert.equal(agentEmptyTextOf('没连上基座，读不到这台电脑上的 Agent。'), '没连上基座，读不到这台电脑上的 Agent。')
  assert.equal(agentEmptyTextOf(''), '没有找到 Agent。')
  assert.equal(agentEmptyTextOf(undefined), '没有找到 Agent。')
})

test('the settings page shows agents without check, connect or manual path controls', () => {
  const html = renderToStaticMarkup(h(EngineSettings, { open: false, engines: [
    { id: 'pi', name: 'Pi', state: 'available', available: true, authenticated: true, version: '1.10.0' },
    { id: 'codex', name: 'Codex CLI', state: 'available', available: true, version: 'codex-cli 0.172.0' },
  ] }))
  assert.match(html, /Pi/)
  assert.match(html, /Codex CLI/)
  assert.match(html, /1\.10\.0/)
  assert.doesNotMatch(html, /没检查过|还不能用|接入|检查/)
  assert.doesNotMatch(html, /命令名或程序路径/)
})

test('a logged-out agent offers only a login action', () => {
  const html = renderToStaticMarkup(h(EngineSettings, { open: false, engines: [
    { id: 'pi', name: 'Pi', state: 'available', available: true, authenticated: false, login: { args: ['login'] } },
  ] }))
  assert.match(html, /登录失效/)
  assert.match(html, />登录</)
})

test('opening settings checks unknown agents and rescans when none were found', () => {
  assert.deepEqual(autoCheckKindsOf([{ id: 'codex', state: 'unknown' }]), ['codex'])
  assert.deepEqual(autoCheckKindsOf([]), [], '一台都没找到时整机重扫，不把空列表当结束')
  assert.equal(autoCheckKindsOf([], '没连上基座，读不到这台电脑上的 Agent。'), null)
  assert.equal(autoCheckKindsOf([{ id: 'pi', state: 'available' }]), null)
})
