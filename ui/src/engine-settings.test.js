import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { EngineSettings, agentEmptyTextOf, agentRowOf, agentRowsOf, agentStateLabel, autoCheckKindsOf, looksLikePathOf, missingAgentNamesOf, versionLabelOf } from './engine-settings.js'

test('the version line leaves out the name it sits next to', () => {
  assert.equal(versionLabelOf('2.1.311 (Claude Code)', 'Claude Code'), '2.1.311')
  assert.equal(versionLabelOf('codex-cli 0.172.0', 'Codex CLI'), '0.172.0')
  assert.equal(versionLabelOf('1.6.1', 'Pi'), '1.6.1')
  assert.equal(versionLabelOf('', 'Pi'), '')
  assert.equal(versionLabelOf(undefined, 'Pi'), '')
})

test('an agent reads as usable, unchecked, unusable or logged out', () => {
  assert.equal(agentStateLabel({ state: 'available', available: true }), '可用')
  assert.equal(agentStateLabel({ state: 'unknown' }), '没检查过')
  assert.equal(agentStateLabel({ state: 'unavailable', available: false }), '不可用')
  assert.equal(agentStateLabel({ state: 'available', available: true, authenticated: false }), '登录失效')
})

test('a row says where the agent is and why it cannot be used', () => {
  const row = agentRowOf({
    id: 'pi',
    name: 'Pi',
    state: 'unavailable',
    available: false,
    reason: '这个版本的 pi 缺 --extension：先升级再用。',
    version: '1.6.1',
    binary: '/usr/local/bin/pi',
    login: { args: ['login'], command: 'pi' },
  })
  assert.equal(row.name, 'Pi')
  assert.equal(row.state, '不可用')
  assert.equal(row.version, '1.6.1', '版号跟名字排在一行')
  assert.match(row.detail, /1\.6\.1 · \/usr\/local\/bin\/pi/)
  assert.match(row.reason, /--extension/)
  assert.equal(row.canLogin, true, '有登录入口才给登录按钮')
})

test('a usable agent has no reason and no login button', () => {
  const row = agentRowOf({ id: 'claude', name: 'Claude Code', state: 'available', available: true, authenticated: true })
  assert.equal(row.usable, true)
  assert.equal(row.reason, '')
  assert.equal(row.canLogin, false)
  assert.equal(row.detail, '')
})

test('an unchecked agent says so instead of looking broken', () => {
  const row = agentRowsOf([{ id: 'codex', state: 'unknown', reason: '还没有检查过这个 Agent' }])[0]
  assert.equal(row.state, '没检查过')
  assert.equal(row.usable, false)
  assert.equal(row.reason, '还没有检查过这个 Agent')
})

test('an unreachable base says so instead of "no agent"', () => {
  assert.equal(agentEmptyTextOf('没连上基座，读不到这台电脑上的 Agent。'), '没连上基座，读不到这台电脑上的 Agent。')
  assert.equal(agentEmptyTextOf(''), '没有找到 Agent。')
  assert.equal(agentEmptyTextOf(undefined), '没有找到 Agent。')
})

test('an installed but undriven agent offers an explicit 接入 action', () => {
  const row = agentRowOf({ id: 'gemini', name: 'Gemini CLI', state: 'unsupported', available: false })
  assert.equal(row.canLogin, false)
  assert.equal(row.canRegister, true)
  assert.match(row.reason, /还没接入/)
})

test('an engine with an old profile says it needs one more 接入', () => {
  const row = agentRowOf({
    id: 'my-agent',
    name: 'My Agent',
    state: 'unsupported',
    reason: '附带的设置是旧版本，重新接入一次就能用。',
    binary: '/usr/local/bin/my-agent',
  })
  assert.equal(row.state, '还不能用')
  assert.equal(row.canRegister, true)
  assert.equal(row.reason, '附带的设置是旧版本，重新接入一次就能用。')
  assert.equal(row.binary, '/usr/local/bin/my-agent', '重新接入时带上已知入口')
})

test('an installed but undriven agent is listed as “还不能用”, not hidden', () => {
  const rows = agentRowsOf([
    { id: 'gemini', name: 'Gemini CLI', state: 'unsupported', available: false, binary: '/usr/local/bin/gemini' },
    { id: 'pi', name: 'Pi', state: 'available', available: true, authenticated: true },
  ])
  assert.deepEqual(rows.map(row => row.id), ['pi', 'gemini'], '能用的排前面')
  assert.equal(rows[1].state, '还不能用')
  assert.equal(rows[1].canRegister, true)
  assert.match(rows[1].reason, /还没接入/)
})

test('not-installed agents are not rows, but the page still names them', () => {
  const engines = [
    { id: 'claude', name: 'Claude Code', state: 'unavailable', available: false, reason: '没找到 claude 命令' },
    { id: 'pi', name: 'Pi', state: 'available', available: true, authenticated: true },
  ]
  const rows = agentRowsOf(engines)
  assert.deepEqual(rows.map(row => row.id), ['pi'])
  assert.deepEqual(missingAgentNamesOf(engines), ['Claude Code'])
  const html = renderToStaticMarkup(h(EngineSettings, { open: false, engines }))
  assert.match(html, /Pi/)
  // 不静默：少了谁要写在原地，并给一个可以再扫一次或直接指路的入口。
  assert.match(html, /没找到：Claude Code/)
  assert.match(html, /aria-label="命令名或程序路径"/)
  assert.match(html, /再扫一次/)
  assert.match(html, /接入/)
})

test('a package installed outside PATH can be registered by name or by path', () => {
  const engines = [{ id: 'codex', name: 'Codex CLI', state: 'unavailable', available: false, reason: '没找到 codex 命令' }]
  assert.deepEqual(missingAgentNamesOf(engines), ['Codex CLI'])
  const html = renderToStaticMarkup(h(EngineSettings, { open: false, engines }))
  assert.match(html, /没找到：Codex CLI/)
  assert.match(html, /placeholder="命令名或程序路径/)
})

test('a typed command name is not mistaken for a path', () => {
  assert.equal(looksLikePathOf('codex'), false)
  assert.equal(looksLikePathOf('codex.cmd'), false)
  assert.equal(looksLikePathOf('C:\\Tools\\codex.cmd'), true)
  assert.equal(looksLikePathOf('/usr/local/bin/codex'), true)
  assert.equal(looksLikePathOf('./bin/codex'), true)
})

test('the settings list offers one entry: type a name or paste a path', () => {
  const html = renderToStaticMarkup(h(EngineSettings, { open: false, engines: [
    { id: 'gemini', name: 'Gemini CLI', state: 'unsupported', available: false },
  ] }))
  assert.match(html, /接入/)
  assert.match(html, /命令名或程序路径/)
  // 不再有第二个“接入其他程序…”入口和它抢同一个动作。
  assert.doesNotMatch(html, /接入其他程序/)
})

test('a usable agent gets no 接入 action', () => {
  const row = agentRowOf({ id: 'pi', name: 'Pi', state: 'available', available: true, authenticated: true })
  assert.equal(row.canRegister, false)
})

test('opening settings checks unknown agents and rescans when none were found', () => {
  assert.deepEqual(autoCheckKindsOf([{ id: 'codex', state: 'unknown' }]), ['codex'])
  assert.deepEqual(autoCheckKindsOf([]), [], '一台都没找到时整机重扫，不把空列表当结束')
  assert.equal(autoCheckKindsOf([], '没连上基座，读不到这台电脑上的 Agent。'), null)
  assert.equal(autoCheckKindsOf([{ id: 'pi', state: 'available' }]), null)
})
