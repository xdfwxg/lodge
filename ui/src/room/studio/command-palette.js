import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { useOverlay } from '../../overlay.js'
import { openPath } from '../../system.js'
import { homeRelative } from '../../home-path.js'
import { filePathsOf, resolveFilePath } from '../../../../shared/file-path.js'
import { firstResultOf } from '../../../../shared/result-text.js'
import { stepLabelAt, stepTitleOf } from '../../../../shared/step-label.js'

const clip = (value, limit = 46) => {
  const chars = [...String(value ?? '').trim()]
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : chars.join('')
}

// 复制的是结果本身：最后一条带文字的交付结果，其次最后一条成员发言，最后退回目标。
const copyTextOf = room => {
  const stages = Array.isArray(room?.delivery?.stages) ? room.delivery.stages : []
  for (let stageIndex = stages.length - 1; stageIndex >= 0; stageIndex -= 1) {
    const results = Array.isArray(stages[stageIndex]?.results) ? stages[stageIndex].results : []
    for (let resultIndex = results.length - 1; resultIndex >= 0; resultIndex -= 1) {
      const text = String(results[resultIndex]?.resultText ?? '').trim()
      if (text !== '') return firstResultOf(text).lead
    }
  }
  const messages = Array.isArray(room?.messages) ? room.messages : []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.authorId === 'you' || messages[index]?.authorId === 'system') continue
    const text = String(messages[index]?.text ?? '').trim()
    if (text !== '') return firstResultOf(text).lead
  }
  return firstResultOf(String(room?.delivery?.name ?? room?.goal ?? '')).lead
}

const activeStageOf = room => {
  if (Number.isInteger(room?.needsYou?.stage)) return room.needsYou.stage
  const stages = Array.isArray(room?.stages) ? room.stages : []
  const index = stages.findIndex(stage => stage?.state === 'active')
  return index < 0 ? null : index
}

const rewindStageOf = room => {
  const stages = Array.isArray(room?.delivery?.stages) ? room.delivery.stages : []
  return stages.map(stage => stage.kind).lastIndexOf('deliverable')
}

const stageHintOf = (room, index) => {
  const stages = Array.isArray(room?.stages) ? room.stages : []
  return stepTitleOf(stages[index]?.title ?? '') || stepLabelAt(stages, index) || `第 ${index + 1} 步`
}

const PATH_LIMIT = 60

const pathsOf = room => {
  const found = new Map()
  const repoRoot = typeof room?.repoPath === 'string' && room.repoPath !== ''
    ? room.repoPath
    : (typeof room?.delivery?.workspacePath === 'string' ? room.delivery.workspacePath : '')
  const deliveryRoot = typeof room?.delivery?.workspacePath === 'string' && room.delivery.workspacePath !== ''
    ? room.delivery.workspacePath
    : repoRoot
  // 每个文件带上自己的根：消息按房间工作文件夹，交付物/改动按交付工作文件夹。
  const add = (value, root) => {
    for (const file of filePathsOf(value)) {
      if (found.size >= PATH_LIMIT) return
      const key = resolveFilePath(root, file.path)
      if (!found.has(key)) found.set(key, { ...file, root })
    }
  }
  // 结果优先：交付物 → 改动文件 → 结果正文 → 消息 → 边界。
  for (const artifact of Array.isArray(room?.delivery?.artifacts) ? room.delivery.artifacts : []) add(artifact?.path, deliveryRoot)
  for (const file of Array.isArray(room?.delivery?.changedFiles) ? room.delivery.changedFiles : []) add(file, deliveryRoot)
  for (const stage of Array.isArray(room?.delivery?.stages) ? room.delivery.stages : []) {
    for (const result of Array.isArray(stage?.results) ? stage.results : []) add(result?.resultText, deliveryRoot)
  }
  for (const message of Array.isArray(room?.messages) ? room.messages : []) add(message?.text, repoRoot)
  for (const step of Array.isArray(room?.workRound?.boundary?.steps) ? room.workRound.boundary.steps : []) {
    for (const file of Array.isArray(step?.files) ? step.files : []) add(file, repoRoot)
  }
  return [...found.values()]
}

// 列表是纯投影：搜索、动作顺序都在这里定，组件只管键盘和打开/收起。
export const commandItemsOf = (room, handlers = {}) => {
  const items = []
  // 交付后的“接着做”和“历史”放在同一个动作面板里：目标的又一轮和过去几轮都能从这里找到。
  if (room?.demo !== true && room?.state === 'idle' && room?.workRound?.status === 'completed') {
    items.push({
      id: 'continue-goal',
      label: '接着做这件事',
      hint: '沿用当前目标',
      keywords: 'continue 继续 接着做 同一目标',
      run: () => handlers.continue?.(),
    })
  }
  const copyText = copyTextOf(room)
  if (copyText !== '') {
    items.push({
      id: 'copy-result',
      label: '复制结果',
      hint: clip(copyText),
      keywords: 'copy 复制 结果',
      run: () => handlers.copy?.(copyText),
    })
  }
  const rewind = rewindStageOf(room)
  if (rewind >= 0 && room?.demo !== true) {
    items.push({
      id: `rewind:${rewind}`,
      label: '退回重做',
      hint: stageHintOf(room, rewind),
      keywords: 'rewind 退回 重做 改 retry 重试 再跑',
      run: () => handlers.rewind?.(rewind),
    })
  }
  const retry = activeStageOf(room)
  if (retry !== null) {
    items.push({
      id: `retry:${retry}`,
      label: '重试这一步',
      hint: stageHintOf(room, retry),
      keywords: 'retry 重试 再跑',
      run: () => handlers.retry?.(retry),
    })
  }
  items.push({
    id: 'history',
    label: '历史',
    hint: '所有轮次',
    keywords: 'history 历史 轮次 记录',
    run: () => handlers.history?.(),
  })
  for (const file of pathsOf(room)) {
    items.push({
      id: `file:${file.path}`,
      label: homeRelative(file.path),
      hint: '打开文件',
      keywords: `file open 文件 打开 ${file.path}`,
      run: () => handlers.openFile?.(file.path, file.root),
    })
  }
  return items
}

const matches = (item, query) => {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = `${item.label} ${item.hint} ${item.keywords ?? ''}`.toLowerCase()
  return words.every(word => haystack.includes(word))
}

export function StudioCommandPalette({ room, actions }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [status, setStatus] = useState('')
  const itemRefs = useRef([])
  const root = typeof room?.repoPath === 'string' && room.repoPath !== ''
    ? room.repoPath
    : (typeof room?.delivery?.workspacePath === 'string' ? room.delivery.workspacePath : '')

  const close = () => { setOpen(false); setStatus('') }
  const overlay = useOverlay({ label: '动作', onClose: close, active: open })

  const revealRewind = () => {
    close()
    setTimeout(() => {
      const button = document.querySelector('.studio-delivery-rewind')
      if (!(button instanceof HTMLElement)) return
      button.click()
      document.querySelector('.studio-delivery-rewind-form input')?.focus?.()
    }, 0)
  }

  const items = useMemo(() => {
    if (!open) return []
    return commandItemsOf(room, {
      continue: () => {
        close()
        void actions?.continueGoal?.()
      },
      history: () => {
        close()
        actions?.openHistory?.()
      },
      copy: async text => {
        if (typeof navigator === 'undefined' || navigator.clipboard === undefined) {
          setStatus('没能复制')
          return
        }
        try {
          await navigator.clipboard.writeText(text)
          setStatus('已复制')
          setTimeout(() => setStatus(''), 1500)
        } catch {
          setStatus('没能复制')
        }
      },
      rewind: revealRewind,
      retry: stage => {
        close()
        void Promise.resolve(actions?.retry?.(stage, '')).then(result => {
          if (result?.ok === false) actions?.notice?.(result?.error ?? '这一步没能重新派出去')
        }).catch(() => {
          actions?.notice?.('这一步没能重新派出去')
        })
      },
      openFile: (path, pathRoot) => {
        const target = resolveFilePath(pathRoot ?? root, path)
        if (target === '') return
        close()
        void openPath(target).catch(() => {
          actions?.notice?.(`没能打开 ${homeRelative(path)}。文件可能已经被移动或删除了。`)
        })
      },
    })
  }, [open, room, root, actions])

  const filtered = useMemo(() => items.filter(item => matches(item, query)), [items, query])

  useEffect(() => {
    setActive(0)
  }, [query, open])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setActive(0)
    setStatus('')
  }, [open])

  useEffect(() => {
    itemRefs.current[active]?.scrollIntoView({ block: 'nearest' })
  }, [active, filtered])

  useEffect(() => {
    if (active >= filtered.length) setActive(Math.max(0, filtered.length - 1))
  }, [active, filtered.length])

  useEffect(() => {
    const onKeyDown = event => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
      if (event.key.toLowerCase() !== 'k') return
      event.preventDefault()
      if (open) {
        close()
        return
      }
      if (document.querySelector('.crew-overlay') !== null) return
      setOpen(true)
    }
    const onOpen = () => {
      if (document.querySelector('.crew-overlay') !== null) return
      setOpen(true)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('lodge:open-actions', onOpen)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('lodge:open-actions', onOpen)
    }
  }, [open])

  if (!open) return null

  const run = item => {
    if (item === undefined) return
    item.run()
  }
  const onRootKeyDown = event => {
    overlay.onKeyDown(event)
    if (event.defaultPrevented) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (filtered.length > 0) setActive(index => Math.min(index + 1, filtered.length - 1))
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (filtered.length > 0) setActive(index => Math.max(index - 1, 0))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      run(filtered[active])
    }
  }

  return h('div', {
    className: 'crew-command-overlay',
    onClick: event => { if (event.target === event.currentTarget) close() },
    ...overlay,
    onKeyDown: onRootKeyDown,
  },
  h('div', { className: 'crew-command' },
    h('input', {
      className: 'crew-command-input',
      type: 'search',
      role: 'combobox',
      autoFocus: true,
      value: query,
      placeholder: '搜索动作或文件…',
      'aria-label': '搜索动作',
      'aria-expanded': true,
      'aria-controls': 'crew-command-list',
      'aria-autocomplete': 'list',
      'aria-activedescendant': filtered[active] === undefined ? undefined : `crew-command-option-${active}`,
      onChange: event => setQuery(event.currentTarget.value),
    }),
    h('div', { id: 'crew-command-list', className: 'crew-command-list', role: 'listbox', 'aria-label': '动作' },
      filtered.length === 0
        ? h('p', { className: 'crew-command-empty' }, '没有匹配的动作')
        : filtered.map((item, index) => h('button', {
          key: item.id,
          id: `crew-command-option-${index}`,
          ref: node => { itemRefs.current[index] = node },
          type: 'button',
          role: 'option',
          'aria-selected': index === active,
          className: 'crew-command-item',
          'data-active': index === active ? 'true' : 'false',
          onMouseEnter: () => setActive(index),
          onClick: () => run(item),
        },
        h('span', { className: 'crew-command-label' }, item.label),
        h('span', { className: 'crew-command-hint' }, item.hint)))),
    status === ''
      ? null
      : h('p', { className: 'crew-command-status', role: 'status' }, status)))
}
