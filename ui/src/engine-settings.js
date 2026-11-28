import { createElement as h, useEffect, useRef, useState } from 'react'
import { engineBlockLabel, engineBlockReason } from '../../shared/engine-readiness.js'
import { canInstallInTerminal, checkEngines, installAgentCommand, registerEngine } from './system.js'
import { missingAgentsOf } from '../../shared/agent-catalog.js'
import { useEngineLogin } from './engine-login.js'

// 一台 Agent 在人眼里只有三种状态：能用、不能用、还没检查过。
// 登录失效单独说，因为它有明确的下一步（去登录），不是“坏了”。
export const agentStateLabel = engine => {
  if (engine?.authenticated === false) return '登录失效'
  if (engine?.state === 'unknown') return '没检查过'
  // 装是装了，平台还没接：能查到，不冒充可用。
  if (engine?.state === 'unsupported') return '还不能用'
  // 「可用」和成员选择器用同一份规则：模型、登录、装没装只看 engineBlockReason。
  if (engine?.state === 'available') {
    const reason = engineBlockReason(engine)
    return reason === '' ? '可用' : engineBlockLabel(reason)
  }
  return '不可用'
}

// 一行要能回答三个问题：是什么、哪个版本、为什么不能用。
// 装在哪只在这行说不清时才有用，所以留给悬停提示，不占正文。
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
  const state = agentStateLabel(engine)
  const name = engine.name ?? engine.id
  // 原因只从这一份规则来：能用的不给原因，不能用的说清楚为什么。
  const reason = engine?.state === 'unsupported'
    ? '装了，但还没接入；点“检查并登记”，它自己会说明能做什么。'
    : engineBlockReason(engine)
  return {
    id: engine.id,
    name,
    state,
    usable: state === '可用',
    version: versionLabelOf(engine.version, name),
    detail: [engine.version, engine.binary].filter(value => typeof value === 'string' && value !== '').join(' · '),
    reason: reason === '' ? '' : reason,
    canLogin: Array.isArray(engine.login?.args) && engine.login.args.length > 0,
    // 装了但还没接的，可以试一次自动注册；接好了的不再提供这个动作。
    canRegister: engine?.state === 'unsupported',
  }
}

export const agentRowsOf = engines => (engines ?? [])
  .map(agentRowOf)
  // 能用的排前面；装了但还没接入的排最后，不抢注意力。
  .sort((a, b) => Number(a.state === '还不能用') - Number(b.state === '还不能用'))

// 空列表有两种：真的没装，和读不到。后者要把原因写在原地。
export const agentEmptyTextOf = issue => (typeof issue === 'string' && issue !== '' ? issue : '没有找到 Agent。')

// 「本机的 Agent」：只看和修，不在这里挑谁干活。选人仍然由建房和房间决定。
export function EngineSettings({ open = false, engines = [], issue = '', onRefresh = null }) {
  const [checking, setChecking] = useState(false)
  const [registering, setRegistering] = useState('')
  const [registerNote, setRegisterNote] = useState('')
  const [copied, setCopied] = useState('')
  const [installNote, setInstallNote] = useState('')
  const checkedOnOpen = useRef(false)
  const { busyId, note, login, reset } = useEngineLogin(onRefresh)
  const list = Array.isArray(engines) ? engines : []

  const runCheck = async kinds => {
    const wanted = kinds.filter(kind => typeof kind === 'string' && kind !== '')
    if (wanted.length === 0) return
    setChecking(true)
    try {
      await checkEngines(wanted)
      await onRefresh?.()
    } catch {
      // 检查失败不改写已有原因：还是那句“没有能用的”，原因由检查结果自己说。
    } finally {
      setChecking(false)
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

  // 注册一台：跑一次冒烟。成功就刷新列表，并说清它拿到了哪一档能力。
  const runRegister = async id => {
    if (registering !== '') return
    setRegistering(id)
    setRegisterNote('')
    try {
      const fresh = await registerEngine({ id })
      const engine = fresh.find(item => item.id === id) ?? null
      const canWork = engine?.capabilities?.tools === true && engine?.capabilities?.contracts === true
      setRegisterNote(engine === null
        ? '已登记，再检查一次看看状态。'
        : canWork ? '已登记：能进工作室。' : '已登记：只会说话，暂时进不了工作室。')
      await onRefresh?.()
    } catch (error) {
      setRegisterNote(String(error?.message ?? error))
    } finally {
      setRegistering('')
    }
  }

  // 还没装的：给出装什么、去哪看文档；装完回来点“检查并登记”。只展示，不替用户执行。
  const missing = missingAgentsOf(list)
  const copyCommand = async id => {
    const item = missing.find(entry => entry.id === id)
    if (item?.install === undefined) return
    try {
      await globalThis.navigator?.clipboard?.writeText(item.install)
      setCopied(id)
      setTimeout(() => setCopied(''), 1500)
    } catch {
      setCopied('')
    }
  }

  // 桌面版能在终端里直接装（主进程弹确认卡）；网页版只给复制。
  const canRunInTerminal = canInstallInTerminal()
  const runInstall = async id => {
    setInstallNote('')
    try {
      const result = await installAgentCommand(id)
      if (result.ok === true) setInstallNote('已在终端里开始安装；装好后回来点“检查并登记”。')
    } catch (error) {
      setInstallNote(String(error?.message ?? error))
    }
  }

  const rows = agentRowsOf(list)
  // 空列表有两种：真的没装，和读不到。后者必须说清，并给它一个重连的动作。
  const emptyText = agentEmptyTextOf(issue)
  const check = () => void runCheck(rows.map(row => row.id))
  return h('section', { className: 'crew-agent-settings' },
    h('div', { className: 'crew-agent-head' },
      h('span', { className: 'crew-field-label' }, '本机的 Agent'),
      // 一个列表只留一个动作：真要单独修哪台，重新检查也不比整排检查省事。
      h('button', {
        type: 'button',
        className: 'crew-agent-action',
        disabled: checking,
        onClick: check,
      }, checking ? '正在检查…' : issue !== '' ? '重试' : '检查')),
    rows.length === 0
      ? h('p', { className: 'crew-agent-empty' }, emptyText)
      : h('ul', { className: 'crew-agent-list' },
        rows.map(row => h('li', { key: row.id, className: 'crew-agent-row' },
          // 版号跟名字走，装在哪留给悬停：正文只回答“这台能不能用”。
          h('div', { className: 'crew-agent-line', title: row.detail },
            h('span', { className: 'crew-agent-name' }, row.name),
            row.version === '' ? null : h('span', { className: 'crew-agent-version' }, row.version),
            h('span', {
              className: 'crew-agent-state',
              'data-state': row.usable ? 'ok' : row.state === '没检查过' ? 'wait' : 'bad',
            }, row.state)),
          row.reason === '' ? null : h('p', { className: 'crew-agent-reason' }, row.reason),
          row.canLogin || row.canRegister
            ? h('div', { className: 'crew-agent-actions' },
              row.canLogin
                ? h('button', {
                  type: 'button',
                  className: 'crew-agent-action',
                  disabled: busyId !== '',
                  onClick: () => void login(list.find(engine => engine.id === row.id)),
                }, '登录')
                : null,
              row.canRegister
                ? h('button', {
                  type: 'button',
                  className: 'crew-agent-action',
                  disabled: registering !== '',
                  onClick: () => void runRegister(row.id),
                }, registering === row.id ? '正在检查…' : '检查并登记')
                : null)
            : null))),
    missing.length === 0
      ? null
      : h('details', { className: 'crew-agent-catalog' },
        h('summary', null, `还可以接入（${missing.length}）`),
        h('ul', { className: 'crew-agent-catalog-list' },
          missing.map(item => h('li', { key: item.id, className: 'crew-agent-catalog-row' },
            h('div', { className: 'crew-agent-catalog-head' },
              h('span', { className: 'crew-agent-name' }, item.name),
              h('a', {
                className: 'crew-agent-catalog-docs',
                href: item.docs,
                target: '_blank',
                rel: 'noreferrer',
              }, '官方安装文档')),
            h('p', { className: 'crew-agent-reason' }, item.note),
            item.install === undefined
              ? null
              : h('div', { className: 'crew-agent-install' },
                h('code', null, item.install),
                h('button', {
                  type: 'button',
                  className: 'crew-agent-action',
                  onClick: () => void copyCommand(item.id),
                }, copied === item.id ? '已复制' : '复制命令'),
                canRunInTerminal
                  ? h('button', {
                    type: 'button',
                    className: 'crew-agent-action',
                    onClick: () => void runInstall(item.id),
                  }, '在终端运行')
                  : null))))),
    note === '' ? null : h('p', { className: 'crew-field-hint', role: 'status' }, note),
    registerNote === '' ? null : h('p', { className: 'crew-field-hint', role: 'status' }, registerNote),
    installNote === '' ? null : h('p', { className: 'crew-field-hint', role: 'status' }, installNote))
}
