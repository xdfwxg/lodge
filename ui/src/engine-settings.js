import { createElement as h, useEffect, useRef, useState } from 'react'
import { engineBlockLabel, engineBlockReason } from '../../shared/engine-readiness.js'
import { checkEngines, chooseFile, registerEngine } from './system.js'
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
  // 旧画像也有自己的原因（重新接入一次）；没有原因才退回那句通用说明。
  const reason = engine?.state === 'unsupported'
    ? (typeof engine.reason === 'string' && engine.reason !== '' ? engine.reason : '装了，但还没接入。')
    : engineBlockReason(engine)
  return {
    id: engine.id,
    name,
    state,
    usable: state === '可用',
    version: versionLabelOf(engine.version, name),
    detail: [engine.version, engine.binary].filter(value => typeof value === 'string' && value !== '').join(' · '),
    binary: typeof engine.binary === 'string' ? engine.binary : '',
    reason: reason === '' ? '' : reason,
    canLogin: Array.isArray(engine.login?.args) && engine.login.args.length > 0,
    canRegister: state === '还不能用',
  }
}

export const agentRowsOf = engines => (engines ?? [])
  // 没装的不进任何列表；只有本机找到的才出现。
  .filter(engine => engine?.state !== 'unavailable')
  .map(agentRowOf)
  // 能用的排前面；装了但还没接入的排最后，不抢注意力。
  .sort((a, b) => Number(a.state === '还不能用') - Number(b.state === '还不能用'))

// 空列表有两种：真的没装，和读不到。后者要把原因写在原地。
export const agentEmptyTextOf = issue => (typeof issue === 'string' && issue !== '' ? issue : '没有找到 Agent。')

// 没找到的引擎不进列表，但不能静默：要说清少了谁，并给出粘贴路径的入口。
// 只报“有画像、本来该自动发现”的那几台；名单之外的 Agent 不在这里凑数。
export const missingAgentNamesOf = engines => (engines ?? [])
  .filter(engine => engine?.state === 'unavailable')
  .map(engine => engine?.name ?? engine?.id)
  .filter(name => typeof name === 'string' && name !== '')

// 手输的可能是命令名（codex），也可能是完整路径（C:\…\codex.cmd）。
// 路径交给“按路径接入”，命令名交给“按名字再扫一次”，两条都走基座的发现和冒烟。
export const looksLikePathOf = value => {
  const text = String(value ?? '').trim()
  return text.includes('/') || text.includes('\\') || /^[A-Za-z]:/.test(text)
}

// 「本机的 Agent」：只看和修，不在这里挑谁干活。选人仍然由建房和房间决定。
export function EngineSettings({ open = false, engines = [], issue = '', onRefresh = null }) {
  const [checking, setChecking] = useState(false)
  const [registering, setRegistering] = useState('')
  const [registerError, setRegisterError] = useState('')
  const [pastedPath, setPastedPath] = useState('')
  const checkedOnOpen = useRef(false)
  const { busyId, note, login, reset } = useEngineLogin(onRefresh)
  const list = Array.isArray(engines) ? engines : []

  // 接入是用户主动触发的真实动作：会给这台程序跑一次冒烟，必须说清楚在做什么。
  const register = async ({ id = '', path = '' } = {}) => {
    if (registering !== '') return false
    setRegistering(id !== '' ? id : 'file')
    setRegisterError('')
    try {
      const engines = await registerEngine({ id, path })
      await onRefresh?.()
      // 注册成功、引擎仍不可用（装到了但跑不起来）：把原因留在原地，列表会把它藏掉。
      const found = Array.isArray(engines)
        ? engines.find(engine => (id !== '' && engine.id === id) || (path !== '' && engine.binary === path))
        : undefined
      if (found !== undefined && found.state !== 'available'
        && typeof found.reason === 'string' && found.reason !== '') {
        setRegisterError(found.reason)
        return false
      }
      return true
    } catch (error) {
      setRegisterError(String(error?.message ?? error))
      return false
    } finally {
      setRegistering('')
    }
  }

  // 选择器打不开时的兜底，也是“自动发现没扫到”的入口：
  // 命令名让基座按发现目录再扫一次；完整路径直接按路径接入。
  const registerPath = async () => {
    const value = pastedPath.trim()
    if (value === '') {
      setRegisterError('输入命令名或程序路径')
      return
    }
    const ok = looksLikePathOf(value)
      ? await register({ path: value })
      : await register({ id: value })
    if (ok) setPastedPath('')
  }

  const chooseAndRegister = async () => {
    if (registering !== '') return
    setRegisterError('')
    let picked = null
    try {
      picked = await chooseFile()
    } catch (error) {
      setRegisterError(String(error?.message ?? error))
      return
    }
    if (picked === null) return
    await register({ path: picked })
  }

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

  const rows = agentRowsOf(list)
  const missing = missingAgentNamesOf(list)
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
              row.canRegister
                ? h('button', {
                  type: 'button',
                  className: 'crew-agent-action',
                  disabled: registering !== '',
                  // 带上已知入口：旧画像的 id 不在接入名单里，靠路径才能重新探一次。
                  onClick: () => void register({ id: row.id, path: row.binary }),
                }, registering === row.id ? '正在接入…' : '接入')
                : null,
              row.canLogin
                ? h('button', {
                  type: 'button',
                  className: 'crew-agent-action',
                  disabled: busyId !== '',
                  onClick: () => void login(list.find(engine => engine.id === row.id)),
                }, '登录')
                : null)
            : null))),
    // 名单之外的程序也能接：用户不必等我们发一份画像。
    h('div', { className: 'crew-agent-actions' },
      h('button', {
        type: 'button',
        className: 'crew-agent-action',
        disabled: registering !== '',
        onClick: () => void chooseAndRegister(),
      }, registering === 'file' ? '正在接入…' : '接入其他程序…')),
    // 没找到的引擎不静默：说清少了谁，并给出一个可以再扫一次或直接指路的入口。
    missing.length === 0 ? null : h('p', { className: 'crew-field-hint' },
      `没找到：${missing.join('、')}。可以输入命令名让它再扫一次，或把程序路径粘贴到下面接入。`),
    h('div', { className: 'crew-agent-path' },
      h('input', {
        className: 'crew-agent-path-input',
        type: 'text',
        value: pastedPath,
        placeholder: '命令名或程序路径，例如 codex',
        'aria-label': '命令名或程序路径',
        onChange: event => setPastedPath(event.target.value),
        onKeyDown: event => {
          if (event.key === 'Enter') {
            event.preventDefault()
            void registerPath()
          }
        },
      }),
      h('button', {
        type: 'button',
        className: 'crew-agent-action',
        disabled: registering !== '',
        onClick: () => void registerPath(),
      }, registering === 'file' ? '正在接入…' : '接入')),
    registerError === '' ? null : h('p', { className: 'crew-field-hint', role: 'alert' }, registerError),
    note === '' ? null : h('p', { className: 'crew-field-hint', role: 'status' }, note))
}
