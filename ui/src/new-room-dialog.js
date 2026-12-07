import { createElement as h, useEffect, useId, useRef, useState } from 'react'
import { ROOM_TYPE_MANIFEST } from '../../shared/room-types.js'
import { ChevronDownIcon } from './goal-island/glyphs.js'
import { checkEngines, chooseDirectory as pickProjectDirectory } from './system.js'
import { useEngineLogin } from './engine-login.js'
import { engineBlockReason, engineReadiness } from '../../shared/engine-readiness.js'
import { DEFAULT_TRUST_LEVEL, trustLevelOf } from '../../shared/trust-level.js'
import { seedGoalText } from './room-seeds.js'
import { roomNameFromGoal } from './room/name-from-goal.js'
import { gateCardState, HandoffBriefReview } from './room/handoff-brief-review.js'
import { ReceiptReview } from './room/receipt-review.js'
import { WorkspaceMemory } from './room/workspace-memory.js'
import { uiKindOfType } from './room/kinds.js'
import { useOverlay } from './overlay.js'
import { errorSuffix } from './error-text.js'

const FALLBACK_ROOM_TYPES = ROOM_TYPE_MANIFEST.map(({ id, name, description, defaultVerify }) => ({
  id,
  name,
  description,
  defaultVerify,
}))

// 前门只问要做什么；聊天室是次要入口。交接或显式房型已经由上下文决定，不再让人改。
export const canSwitchRoomType = ({ startType = null, seed = null } = {}) => (
  (startType === null || startType === undefined) && (seed === null || seed === undefined)
)

function NewRoomDialog({
  open,
  onClose,
  onCreate,
  roomTypes = [],
  engines = [],
  seed = null,
  onRefresh = null,
  startType = null,
  onWorkspaceMemory = null,
  onReviewWorkspaceMemory = null,
}) {
  const typeChoices = roomTypes.length > 0 ? roomTypes : FALLBACK_ROOM_TYPES
  const studioMembers = uiKindOfType('studio').defaultMembers
  const [roomType, setRoomType] = useState('studio')
  const [goal, setGoal] = useState('')
  const [nameDraft, setNameDraft] = useState('')
  const [repoPath, setRepoPath] = useState('')
  const [desktop, setDesktop] = useState(false)
  // 开房的边界只问一次：权限等级决定这一轮的策略。
  const [trust, setTrust] = useState(DEFAULT_TRUST_LEVEL)
  const [handoffBrief, setHandoffBrief] = useState(null)
  const [handoffBriefReviewed, setHandoffBriefReviewed] = useState(false)
  const [receipt, setReceipt] = useState(null)
  const [busy, setBusy] = useState(false)
  const [checkingEngines, setCheckingEngines] = useState(false)
  const { busyId: loginBusyId, note: loginNote, login: loginEngineFor, reset: resetLogin, clearNote } = useEngineLogin(onRefresh)
  const [error, setError] = useState(null)
  const goalId = useId()
  const nameId = useId()
  const closeRef = useRef(null)
  const overlayProps = useOverlay({ label: '新房间', onClose, active: open })

  // 打开建房流程就是真实需要：还没检查过的引擎检查一次；列表本身从不执行程序。
  const checkedOnOpen = useRef(false)
  useEffect(() => {
    if (!open) {
      checkedOnOpen.current = false
      return
    }
    if (checkedOnOpen.current) return
    checkedOnOpen.current = true
    if (!(engines ?? []).some(item => item.state === 'unknown')) return
    let cancelled = false
    setCheckingEngines(true)
    void checkEngines()
      .then(() => (cancelled ? null : onRefresh?.()))
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setCheckingEngines(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, engines, onRefresh])

  useEffect(() => {
    if (!open) return
    const timer = setTimeout(() => closeRef.current?.focus(), 0)
    return () => clearTimeout(timer)
  }, [open])

  useEffect(() => {
    if (!open) return
    setGoal('')
    setNameDraft('')
    resetLogin()
    setHandoffBrief(null)
    setHandoffBriefReviewed(false)
    setReceipt(null)
    setDesktop(false)
    setTrust(DEFAULT_TRUST_LEVEL)
  }, [open])

  useEffect(() => {
    if (!open) return
    setRoomType(typeChoices.some(item => item.id === startType) ? startType : 'studio')
  }, [open, startType, typeChoices])

  useEffect(() => {
    if (!open || seed === null) return
    setRoomType(uiKindOfType(startType).id)
    setGoal(seedGoalText(seed))
    setHandoffBrief(seed.handoffBrief ?? null)
    setHandoffBriefReviewed(false)
    setReceipt(seed.receipt ?? null)
    if (typeof seed.repoPath === 'string' && seed.repoPath !== '') setRepoPath(seed.repoPath)
    setError(null)
  }, [open, seed?.goal, seed?.conclusion, seed?.sourceName, seed?.sourceRoomId, seed?.handoffBrief, seed?.receipt, startType])

  if (!open) return null

  const roomKind = uiKindOfType(roomType)
  const isChat = roomKind.teamMode === 'fixed'
  const canSwitchType = canSwitchRoomType({ startType, seed }) && typeChoices.length > 1
  const needRepo = !desktop && roomKind.workspace.required(null) && repoPath.trim() === ''
  // 有没有能开工的模型只看一份判断；一家都没装时也要拦住，而不是等服务端拒绝。
  const readiness = engineReadiness(engines, { requireActing: !isChat })
  const noAskingEngine = !isChat && !readiness.canStart
  const hasVerifier = studioMembers.some(member => member.role === 'verifier')
  const studioMissingVerifier = !isChat && roomKind.missingVerifier(hasVerifier)
  const roomTitle = (nameDraft.trim() || roomNameFromGoal(goal)).trim()
  const handoffGate = handoffBrief === null
    ? null
    : gateCardState({
      needsReview: (handoffBrief.disagreements?.length ?? 0) > 0,
      reviewed: handoffBriefReviewed,
    })
  const gatePending = handoffGate?.pendingText ?? null
  // 成员、模型和验收方法都由规划师和验收员决定；建房只要求目标、文件夹和可用模型。
  const canStartStudio = !busy && goal.trim() !== '' && !needRepo && readiness.canStart &&
    (handoffGate === null ? true : handoffGate.ready) && !noAskingEngine
  const startDisabled = busy || goal.trim() === '' || needRepo || !readiness.canStart || (desktop && isChat) || (!isChat && !canStartStudio)

  const changeRepoPath = value => {
    setRepoPath(value)
  }

  const changeDesktop = next => {
    setDesktop(next)
    setError(null)
  }

  const chooseDirectory = async () => {
    try {
      const picked = await pickProjectDirectory()
      if (picked === null) return
      changeRepoPath(picked)
    } catch (caught) {
      setError(`文件夹没能选上${errorSuffix(caught)}`)
    }
  }

  const chooseRoomType = next => {
    if (next === roomType) return
    setRoomType(next)
    if (uiKindOfType(next).workspace.required(null) === false || uiKindOfType(next).teamMode === 'fixed') {
      setDesktop(false)
    }
    setError(null)
  }

  const resetAfterCreate = () => {
    setGoal('')
    setNameDraft('')
    setRoomType('studio')
    setHandoffBrief(null)
    setHandoffBriefReviewed(false)
    setError(null)
    onClose()
  }

  const startChat = async () => {
    if (busy || goal.trim() === '' || needRepo) return
    setBusy(true)
    setError(null)
    try {
      const result = await onCreate(goal.trim(), roomKind.buildRequest({
        goal: goal.trim(),
        name: roomTitle,
        repoPath: repoPath.trim(),
        receipt,
        sourceRoomId: seed?.sourceRoomId,
        sourceName: seed?.sourceName,
      }))
      if (result?.ok !== true) {
        setError(result?.error ?? '聊天室没能建起来')
        return
      }
      resetAfterCreate()
    } catch (caught) {
      setError(`聊天室没能建起来${errorSuffix(caught)}`)
    } finally {
      setBusy(false)
    }
  }

  const startStudio = async () => {
    if (busy || !canStartStudio) return
    setBusy(true)
    setError(null)
    try {
      const result = await onCreate(goal.trim(), roomKind.buildRequest({
        name: roomTitle,
        repoPath: desktop ? '' : repoPath.trim(),
        ...(desktop ? { workspaceProvider: 'desktop' } : {}),
        trust,
        handoffBrief,
        handoffBriefReviewed,
        sourceRoomId: seed?.sourceRoomId,
        sourceName: seed?.sourceName,
      }))
      if (result?.ok !== true) {
        setError(result?.error ?? '房间没能建起来')
        return
      }
      resetAfterCreate()
    } catch (caught) {
      setError(`房间没能建起来${errorSuffix(caught)}`)
    } finally {
      setBusy(false)
    }
  }

  // 建房页只提供登录和模型状态；成员、人数和发言上限都由房间自己决定。
  const setupProps = {
    engines,
    trust,
    onTrust: setTrust,
    onRefresh,
    loginBusyId,
    loginNote,
    onLogin: loginEngineFor,
    onInteraction: clearNote,
  }

  const trustLevel = trustLevelOf(trust)

  // 一台都不能用时把原因说出来：探针给的理由（没找到、版本缺参数、登录失效）不该只沉在数据里。
  const engineProblems = (engines ?? [])
    .map(engine => ({
      name: engine.name ?? engine.id,
      reason: engineBlockReason(engine, { requireActing: !isChat }),
    }))
    .filter(item => item.reason !== '')
  const engineWhy = checkingEngines
    ? '正在检查这台电脑上的 Agent…'
    : engineProblems.length === 0
      ? '这台电脑还没有能用的 Agent。'
      : `这台电脑还没有能用的 Agent：${engineProblems.map(item => `${item.name}（${item.reason}）`).join('；')}`
  const recheckEngines = async () => {
    if (checkingEngines) return
    setCheckingEngines(true)
    try {
      await checkEngines()
      await onRefresh?.()
    } catch {
      // 检查失败不改写原因：还是那句“没有能用的”，下一句由检查结果自己说。
    } finally {
      setCheckingEngines(false)
    }
  }

  const goalField = h('div', { className: 'crew-field' },
    h('label', { className: 'crew-field-label', htmlFor: goalId }, roomKind.goalLabel),
    h('textarea', {
      id: goalId,
      className: 'crew-goal-input crew-goal-lg',
      rows: 4,
      autoFocus: true,
      placeholder: roomKind.goalPlaceholder,
      value: goal,
      onChange: event => setGoal(event.target.value),
    }))

  const nameField = h('div', { className: 'crew-field' },
    h('label', { className: 'crew-field-label', htmlFor: nameId }, '房间名'),
    h('input', {
      id: nameId,
      className: 'crew-goal-input',
      type: 'text',
      maxLength: 60,
      placeholder: roomNameFromGoal(goal) || '自动起名',
      value: nameDraft.trim() === '' ? (roomNameFromGoal(goal) || '') : nameDraft,
      onChange: event => setNameDraft(event.target.value),
    }))

  const desktopField = isChat
    ? null
    : h('label', { className: 'crew-desktop-option' },
      h('input', {
        type: 'checkbox',
        checked: desktop,
        onChange: event => changeDesktop(event.target.checked),
      }),
      h('span', null, '在这台电脑上干活'),
      h('span', { className: 'crew-field-hint' }, '它会看见并操作你的屏幕，随时可以停。'))

  const workspaceField = roomKind.workspace.show(null) === false || desktop
    ? null
    : h('div', { className: 'crew-field' },
      h('b', null, roomKind.workspace.label),
      h('button', {
        type: 'button',
        className: 'crew-path-row',
        title: repoPath === '' ? `选择${roomKind.workspace.label}` : repoPath,
        onClick: () => void chooseDirectory(),
      },
      h('span', {
        className: 'crew-path-value',
        'data-empty': repoPath === '' ? 'true' : undefined,
      }, repoPath === ''
        ? (roomKind.workspace.required(null) ? '选择文件夹' : '不选 · 用 Lodge 的工作区')
        : repoPath),
      h('span', { className: 'crew-path-chevron', 'aria-hidden': 'true' }, h(ChevronDownIcon))),
      roomKind.workspace.hint === '' ? null : h('p', { className: 'crew-field-hint' }, roomKind.workspace.hint))

  const primaryFields = roomKind.primaryFields(setupProps)
  // 房间名、权限和电脑工作区都有默认值；主路径只留目标和文件夹，要改再展开。
  const advancedSummary = isChat
    ? '高级选项'
    : `高级选项 · 权限：${trustLevel?.name ?? '标准'}${desktop ? ' · 在这台电脑上干活' : ''}`
  const advancedField = h('details', { className: 'crew-advanced' },
    h('summary', null,
      h('span', { className: 'crew-advanced-chevron', 'aria-hidden': 'true' }, h(ChevronDownIcon)),
      advancedSummary),
    h('div', { className: 'crew-advanced-body' },
      nameField,
      isChat ? null : desktopField,
      isChat ? null : primaryFields))

  const setupBody = h('div', { className: 'crew-dialog-body' },
    receipt === null ? null : h(ReceiptReview, { receipt }),
    handoffBrief === null
      ? goalField
      : h(HandoffBriefReview, {
        handoffBrief,
        reviewed: handoffBriefReviewed,
        onReviewed: setHandoffBriefReviewed,
        sourceName: seed?.sourceName ?? '',
      }),
    workspaceField,
    advancedField,
    repoPath.trim() === '' || desktop
      ? null
      : h(WorkspaceMemory, {
        key: `memory-${repoPath.trim()}`,
        path: repoPath.trim(),
        onLoad: onWorkspaceMemory,
        onReview: onReviewWorkspaceMemory,
      }),
    isChat ? primaryFields : null,
    // 只装了一家模型时照样开工，只说清这一轮的复核是模型自查。
    new Set((engines ?? []).filter(item => item.available !== false).map(item => item.engine ?? item.id)).size === 1
      ? h('p', { className: 'crew-field-hint' }, '这台电脑只装了一个 Agent：可以开工，复核会是同一个 Agent 自查。')
      : null,
    isChat ? roomKind.setupFields(setupProps) : null,
    error ? h('p', { className: 'crew-dialog-note', role: 'alert', 'data-tone': 'error' }, error) : null)

  const footHint = !readiness.canStart
    ? h('span', { className: 'crew-dialog-foot-hint', role: 'alert' },
      engineWhy,
      h('button', {
        type: 'button',
        className: 'crew-link',
        disabled: checkingEngines,
        onClick: () => void recheckEngines(),
      }, checkingEngines ? '正在检查…' : '重新检查'))
    : studioMissingVerifier
      ? h('span', { className: 'crew-dialog-foot-hint', role: 'alert' }, '还差一位验收员。')
      : needRepo
        ? h('span', { className: 'crew-dialog-foot-hint', role: 'alert' }, '先选工作文件夹')
        : gatePending === null ? null : h('span', { className: 'crew-dialog-foot-hint' }, gatePending)
  const footLead = canSwitchType || footHint !== null
    ? h('div', { className: 'crew-dialog-foot-lead' },
      canSwitchType
        ? h('button', {
          type: 'button',
          className: 'crew-link',
          onClick: () => chooseRoomType(isChat ? 'studio' : 'chat'),
        }, isChat ? '交给工作室' : '先聊聊')
        : null,
      footHint)
    : null

  return h('div', { className: 'crew-overlay', ...overlayProps },
    h('div', { className: 'crew-dialog crew-new-room', onClick: event => event.stopPropagation() },
      h('div', { className: 'crew-dialog-heading' },
        h('h2', null, '新房间')),
      h('div', { className: 'crew-dialog-head' },
        h('button', {
          ref: closeRef,
          type: 'button',
          className: 'crew-dialog-close',
          'aria-label': '关闭',
          title: '关闭',
          onClick: onClose,
        }, '×')),
      setupBody,
      h('div', { className: 'crew-dialog-foot' },
        footLead,
        h('button', {
          type: 'button',
          className: 'crew-accept crew-dialog-primary',
          disabled: startDisabled,
          onClick: () => void (isChat ? startChat() : startStudio()),
        }, busy ? '正在创建…' : roomKind.cta)))
  )
}

export { NewRoomDialog }
