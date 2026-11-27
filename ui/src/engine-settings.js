import { createElement as h, useEffect, useRef, useState } from 'react'
import { engineBlockReason } from '../../shared/engine-readiness.js'
import { checkEngines } from './system.js'
import { useEngineLogin } from './engine-login.js'

// 一台 Agent 在人眼里只有三种状态：能用、不能用、还没检查过。
// 登录失效单独说，因为它有明确的下一步（去登录），不是“坏了”。
export const agentStateLabel = engine => {
  if (engine?.authenticated === false) return '登录失效'
  if (engine?.state === 'available') return '可用'
  if (engine?.state === 'unknown') return '没检查过'
  return '不可用'
}

// 一行要能回答三个问题：是什么、在哪、为什么不能用。
export const agentRowOf = engine => {
  const state = agentStateLabel(engine)
  const reason = engine?.available === true && engine?.authenticated !== false
    ? ''
    : engineBlockReason(engine)
  return {
    id: engine.id,
    name: engine.name ?? engine.id,
    state,
    usable: engine?.available === true && engine?.authenticated !== false,
    detail: [engine.version, engine.binary].filter(value => typeof value === 'string' && value !== '').join(' · '),
    reason: reason === '' ? '' : reason,
    canLogin: Array.isArray(engine.login?.args) && engine.login.args.length > 0,
  }
}

export const agentRowsOf = engines => (engines ?? []).map(agentRowOf)

// 「本机的 Agent」：只看和修，不在这里挑谁干活。选人仍然由建房和房间决定。
export function EngineSettings({ open = false, engines = [], onRefresh = null }) {
  const [busy, setBusy] = useState({})
  const checkedOnOpen = useRef(false)
  const { busyId, note, login, reset } = useEngineLogin(onRefresh)
  const list = Array.isArray(engines) ? engines : []

  const runCheck = async kinds => {
    const wanted = kinds.filter(kind => typeof kind === 'string' && kind !== '')
    if (wanted.length === 0) return
    setBusy(current => ({ ...current, ...Object.fromEntries(wanted.map(kind => [kind, true])) }))
    try {
      await checkEngines(wanted)
      await onRefresh?.()
    } catch {
      // 检查失败不改写已有原因：还是那句“没有能用的”，原因由检查结果自己说。
    } finally {
      setBusy(current => {
        const next = { ...current }
        for (const kind of wanted) delete next[kind]
        return next
      })
    }
  }

  // 打开设置就是真实需要：没检查过的 Agent 检查一次；列表本身从不执行程序。
  useEffect(() => {
    if (!open) {
      checkedOnOpen.current = false
      return
    }
    if (checkedOnOpen.current) return
    checkedOnOpen.current = true
    const unknown = list.filter(engine => engine.state === 'unknown').map(engine => engine.id)
    if (unknown.length === 0) return
    void runCheck(unknown)
  }, [open, list])

  useEffect(() => {
    if (!open) reset()
  }, [open, reset])

  const rows = agentRowsOf(list)
  const anyBusy = rows.some(row => busy[row.id] === true)
  return h('section', { className: 'crew-agent-settings' },
    h('div', { className: 'crew-field-head' },
      h('span', { className: 'crew-field-label' }, '本机的 Agent'),
      h('button', {
        type: 'button',
        className: 'crew-link',
        disabled: anyBusy || rows.length === 0,
        onClick: () => void runCheck(rows.map(row => row.id)),
      }, anyBusy ? '正在检查…' : '全部检查')),
    h('p', { className: 'crew-field-hint' }, '这台电脑上装了哪些 Agent，能不能用。'),
    rows.length === 0
      ? h('p', { className: 'crew-field-hint' }, '还没有找到 Agent；装好之后点“全部检查”。')
      : h('ul', { className: 'crew-agent-list' },
        rows.map(row => h('li', { key: row.id, className: 'crew-agent-row' },
          h('div', { className: 'crew-agent-head' },
            h('b', { className: 'crew-agent-name' }, row.name),
            h('span', {
              className: 'crew-agent-state',
              'data-state': row.usable ? 'ok' : row.state === '没检查过' ? 'wait' : 'bad',
            }, row.state)),
          row.detail === '' ? null : h('p', { className: 'crew-agent-detail' }, row.detail),
          row.reason === '' ? null : h('p', { className: 'crew-agent-reason' }, row.reason),
          h('div', { className: 'crew-agent-actions' },
            h('button', {
              type: 'button',
              className: 'crew-link',
              disabled: busy[row.id] === true,
              onClick: () => void runCheck([row.id]),
            }, busy[row.id] === true ? '正在检查…' : '重新检查'),
            row.canLogin
              ? h('button', {
                type: 'button',
                className: 'crew-link',
                disabled: busyId !== '',
                onClick: () => void login(list.find(engine => engine.id === row.id)),
              }, '登录')
              : null)))),
    note === '' ? null : h('p', { className: 'crew-field-hint', role: 'status' }, note))
}
