import { createElement as h, useEffect, useMemo, useState } from 'react'
import { createStore, useStore } from './store.js'
import { Sidebar } from './views/sidebar.js'
import { RoomView } from './views/room-view.js'
import { RoundView } from './views/round-view.js'
import { RoomRoundsView } from './views/rounds-view.js'
import { LODGE_ROOM_ID } from '../../shared/lodge.js'
import { ProfileDialog } from './profile-dialog.js'
import { useProfileSync } from './app/use-profile-sync.js'
import { useAttention } from './app/use-attention.js'
import { onCommand, onOpenRoom } from './system.js'
import { NewRoomDialog } from './new-room-dialog.js'
import { StatePanel } from './state-panel.js'
import { startupNoticeOf } from './app/startup.js'
import { humanErrorText } from './error-text.js'

export function App() {
  const store = useMemo(createStore, [])
  const state = useStore(store)
  const profile = useProfileSync(state.profile)
  const [profileOpen, setProfileOpen] = useState(false)
  // 定时目标的 run 房是历史，不占侧栏和菜单；目标本身仍是同一行。
  const { orderedRooms, sidebarRooms, needsText } = useAttention(state.rooms)
  const [dialog, setDialog] = useState(false)
  const [seed, setSeed] = useState(null)
  const [startType, setStartType] = useState(null)
  const [history, setHistory] = useState(null)
  const [roundsFor, setRoundsFor] = useState(null)
  const openDialog = (seedValue = null, roomType = null) => {
    setSeed(seedValue)
    setStartType(roomType)
    setDialog(true)
  }
  const closeDialog = () => {
    setDialog(false)
    setSeed(null)
    setStartType(null)
  }

  const liveText = state.phase === 'reconnecting'
    ? '连接中断，正在重连'
    : state.phase === 'loading' ? '正在加载' : ''
  const liveRegion = h('div', { className: 'visually-hidden', role: 'status', 'aria-live': 'polite' }, liveText)
  const needsRegion = h('div', { className: 'visually-hidden', role: 'status', 'aria-live': 'polite' }, needsText)
  // 动作被拒（复核还在跑、这一轮还没停稳）不能悄无声息：安静地说一句，几秒后自己收走。
  const settled = state.phase === 'live' || state.phase === 'ready'
  const actionError = settled && typeof state.error === 'string' && state.error !== ''
    ? state.error
    : ''
  useEffect(() => {
    if (actionError === '') return undefined
    const timer = setTimeout(() => store.clearError(), 6000)
    return () => clearTimeout(timer)
  }, [actionError, store])
  const errorToast = actionError === ''
    ? null
    : h('div', { className: 'crew-action-error', role: 'status' },
      h('span', { className: 'crew-action-error-text' }, humanErrorText(actionError, '没做成，再试一次')),
      h('button', {
        type: 'button',
        className: 'crew-action-error-close',
        'aria-label': '知道了',
        onClick: () => store.clearError(),
      }, '×'))

  useEffect(() => {
    store.start()
    return () => store.disconnect()
  }, [store])

  // 桌面菜单和通知走同一条桥；Web 版没有桥时这里是空操作。
  useEffect(() => {
    const offOpen = onOpenRoom?.(id => {
      if (typeof id !== 'string' || id === '') return
      setProjectId(null)
      setHistory(null)
      setRoundsFor(null)
      store.select(id)
    })
    const offCommand = onCommand?.(command => {
      if (command === 'new-room') openDialog()
      if (command === 'search') window.dispatchEvent(new CustomEvent('lodge:focus-search'))
    })
    return () => {
      offOpen?.()
      offCommand?.()
    }
  }, [store])

  const lodgeRoom = state.rooms.find(room => room.id === LODGE_ROOM_ID || room.lodge === true) ?? null

  // macOS 惯例：⌘N 新房间，⌘1..9 切房间；弹窗打开时不抢键。
  useEffect(() => {
    const onKeyDown = event => {
      if (event.defaultPrevented || dialog) return
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
      if (event.key.toLowerCase() === 'n') {
        event.preventDefault()
        openDialog()
        return
      }
      if (!/^[1-9]$/.test(event.key)) return
      const room = orderedRooms[Number(event.key) - 1]
      if (room === undefined) return
      event.preventDefault()
      setProjectId(null)
      setHistory(null)
      setRoundsFor(null)
      store.select(room.id)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [dialog, lodgeRoom, orderedRooms, store])

  const dialogNode = h(NewRoomDialog, {
    open: dialog,
    onClose: closeDialog,
    roomTypes: state.roomTypes ?? [],
    engines: state.engines ?? [],
    seed,
    onRefresh: () => store.refresh(),
    startType,
    onCreate: (goal, answers) => store.createRoom(goal, answers),
    onWorkspaceMemory: path => store.workspaceMemory(path),
    onReviewWorkspaceMemory: (path, memoryId, decision) => store.reviewWorkspaceMemory(path, memoryId, decision),
  })

  const room = state.rooms.find(item => item.id === state.activeId)
    ?? orderedRooms[0]
    ?? null

  // 房间视图把连接状态交给岛，排在岛下面；只有没有岛的画面才用顶部浮条。
  const roomIsShown = room !== null && roundsFor !== room.id && (history === null || history.roomId !== room.id)
  const connectionBanner = state.phase === 'reconnecting' && !roomIsShown
    ? h('div', { className: 'crew-connection-banner', role: 'status' }, '连接中断，正在重连…')
    : null

  const firstRun = state.rooms.length === 0
  const startup = startupNoticeOf(state)
  const retry = h('div', { className: 'crew-state-actions' },
    h('button', {
      type: 'button',
      className: 'crew-accept',
      onClick: () => void store.refresh(),
    }, '重试'),
    // 第一间房一直准备不出来时，人仍然可以自己开一间，不被卡在等待页。
    firstRun
      ? h('button', {
        type: 'button',
        className: 'crew-ghost',
        onClick: () => openDialog(),
      }, '新建房间')
      : null)
  return h('div', { className: 'dsb-frame', 'data-solo': firstRun ? 'true' : undefined },
    connectionBanner,
    errorToast,
    firstRun
      ? null
      : h(Sidebar, {
        state: { ...state, rooms: sidebarRooms },
        onSelect: id => {
          setHistory(null)
          setRoundsFor(null)
          store.select(id)
        },
        onNew: () => openDialog(),
        lodgeRoom,
        profile,
        onProfile: () => setProfileOpen(true),
        onHoldMember: (roomId, memberId, held) => store.holdMember(roomId, memberId, held),
        engines: state.engines ?? [],
        onSwapBody: (roomId, memberId, engine, spec) => store.swapBodyIn(roomId, memberId, engine, spec),
        onPolicy: (id, policy) => store.setRoomPolicy(id, policy),
        onWebhook: (id, action) => store.roomWebhook(id, action),
        onRename: (id, name) => store.renameRoom(id, name),
        onArchive: (id, archived) => store.archiveRoom(id, archived),
        onDelete: id => store.deleteRoom(id),
        onRounds: id => {
          setHistory(null)
          setRoundsFor(id)
          store.select(id)
        },
      }),
    room === null
      ? h('main', { className: 'dsb-main crew-home' },
        h('div', { className: 'crew-home-inner' },
          h(StatePanel, {
            title: startup?.title ?? 'Lodge 正在准备…',
            body: startup?.body ?? null,
            tone: startup?.tone ?? 'neutral',
            action: startup?.retry ? retry : null,
          })))
      : roundsFor === room.id
        ? h(RoomRoundsView, {
          room,
          onClose: () => setRoundsFor(null),
          onOpenRound: (roomId, roundId) => {
            setRoundsFor(null)
            store.select(roomId)
            setHistory(roundId === null ? null : { roomId, roundId })
          },
        })
        : history !== null && history.roomId === room.id
          ? h(RoundView, {
            room,
            roundId: history.roundId,
            store,
            onBack: () => setHistory(null),
          })
          : h(RoomView, {
            state,
            room,
            store,
            onStartStudio: seedValue => openDialog(seedValue),
            onStartChat: seedValue => openDialog(seedValue, 'chat'),
            onOpenHistory: () => setRoundsFor(room.id),
          }),
    liveRegion,
    needsRegion,
    dialogNode,
    h(ProfileDialog, {
      open: profileOpen,
      profile: profile ?? { name: '', avatar: null },
      store,
      engines: state.engines ?? [],
      enginesIssue: state.enginesIssue ?? '',
      onRefresh: () => store.refresh(),
      onClose: () => setProfileOpen(false),
      // 保存后由服务端返回的资料更新这一屏；本地不再存第二份昵称。
      onSave: next => { void store.saveProfile(next) },
    }))
}
