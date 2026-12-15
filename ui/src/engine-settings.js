import { createElement as h, useEffect, useRef } from 'react'
import { checkEngines } from './system.js'
import { useEngineLogin } from './engine-login.js'

// 本机发现的 Agent 直接可用：列表不教用户“没检查过 / 还不能用 / 接入”。
// 只有登录失效时给一个登录动作；真跑不起来时在用的地方说一句人话。
const squash = value => String(value ?? '').toLowerCase().replace(/[\s._()-]+/g, '')

// `--version` 的输出常把名字带一遍（“2.1.311 (Claude Code)”“codex-cli 0.172.0”）；
// 名字已经在左边，这一行只留版本号。
export const versionLabelOf = (version, name) => {
  let label = typeof version === 'string' ? version.trim() : ''
  const key = squash(name)
  if (label === '' || key === '') return label
  label = label.replace(/\s*\([^)]*\)/g, group => (squash(group) === key ? '' : group)).trim()
  const [first, ...rest] = label.split(/\s+/)
  if (rest.length > 0 && squash(first) === key) label = rest.join(' ')
  return label.trim()
}

export const agentRowOf = engine => {
  const name = engine?.name ?? engine?.id
  const loggedOut = engine?.authenticated === false
  return {
    id: engine?.id,
    name,
    state: loggedOut ? '登录失效' : '可用',
    version: versionLabelOf(engine?.version, name),
    detail: [engine?.version, engine?.binary].filter(value => typeof value === 'string' && value !== '').join(' · '),
    canLogin: loggedOut && Array.isArray(engine?.login?.args) && engine.login.args.length > 0,
  }
}

// 只列本机找到、能用内置驱动跑起来的；没接驱动的程序不再摆进设置页让人“接入”。
export const agentRowsOf = engines => (engines ?? [])
  .filter(engine => engine?.state === 'available' || engine?.state === 'unknown')
  .map(agentRowOf)

// 空列表有两种：真的没装，和读不到。后者要把原因写在原地。
export const agentEmptyTextOf = issue => (typeof issue === 'string' && issue !== '' ? issue : '没有找到 Agent。')

// 打开设置时该检查哪些：没检查过的点名检查；一台都没找到（且不是读不到）就整机再扫一遍。
// 返回 null 表示不用跑；返回空数组表示重扫全部。
export const autoCheckKindsOf = (engines, issue = '') => {
  if (typeof issue === 'string' && issue !== '') return null
  const list = Array.isArray(engines) ? engines : []
  const unknown = list.filter(engine => engine?.state === 'unknown').map(engine => engine.id)
  if (unknown.length > 0) return unknown
  return list.length === 0 ? [] : null
}

// 「本机的 Agent」：只看本机有什么，不在这里挑谁干活。
export function EngineSettings({ open = false, engines = [], issue = '', onRefresh = null }) {
  const list = Array.isArray(engines) ? engines : []
  const checkedOnOpen = useRef(false)
  const { busyId, note, login, reset } = useEngineLogin(onRefresh)

  // 打开设置就是真实需要：没检查过的 Agent 检查一次；一台都没找到时整机再扫一次。
  // 列表本身从不执行程序，这一步只在用户打开设置时发生。
  useEffect(() => {
    if (!open) {
      checkedOnOpen.current = false
      return
    }
    if (checkedOnOpen.current) return
    checkedOnOpen.current = true
    const wanted = autoCheckKindsOf(list, issue)
    if (wanted === null) return
    void checkEngines(wanted).then(() => onRefresh?.()).catch(() => {})
  }, [open, list, issue])

  useEffect(() => {
    if (!open) reset()
  }, [open, reset])

  const rows = agentRowsOf(list)
  const emptyText = agentEmptyTextOf(issue)
  return h('section', { className: 'crew-agent-settings' },
    h('span', { className: 'crew-field-label' }, '本机的 Agent'),
    rows.length === 0
      ? h('p', { className: 'crew-agent-empty' }, emptyText)
      : h('ul', { className: 'crew-agent-list' },
        rows.map(row => h('li', { key: row.id, className: 'crew-agent-row' },
          h('div', { className: 'crew-agent-line', title: row.detail },
            h('span', { className: 'crew-agent-name' }, row.name),
            row.version === '' ? null : h('span', { className: 'crew-agent-version' }, row.version),
            h('span', {
              className: 'crew-agent-state',
              'data-state': row.canLogin ? 'bad' : 'ok',
            }, row.state)),
          row.canLogin
            ? h('div', { className: 'crew-agent-actions' },
              h('button', {
                type: 'button',
                className: 'crew-agent-action',
                disabled: busyId !== '',
                onClick: () => void login(list.find(engine => engine.id === row.id)),
              }, busyId === row.id ? '正在打开…' : '登录'))
            : null))),
    note === '' ? null : h('p', { className: 'crew-field-hint', role: 'status' }, note))
}
