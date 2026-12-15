import { useSyncExternalStore } from 'react'
import { humanErrorText } from './error-text.js'

const EMPTY = {
  phase: 'loading',
  rooms: [],
  roles: [],
  roomTypes: [],
  engines: [],
  runtime: null,
  profile: null,
  activeId: null,
  error: null,
}

// 重连时用服务端快照补齐房间状态，但保留本地已经收到、比快照更新的消息。
// 同一条消息谁更新看时间戳：流式占位气泡可能只打了半句，服务端的终版更晚，必须以它为准。
// 以前是“本地优先”，断线发生在占位和终版之间时，半句话会永久留在界面上。
const messageTime = message => Number(message?.ts ?? message?.updatedAt ?? 0) || 0
const mergeMessages = (fresh = [], local = []) => {
  const byId = new Map()
  for (const message of fresh) byId.set(message.id, message)
  for (const message of local) {
    const existing = byId.get(message.id)
    byId.set(message.id, existing === undefined || messageTime(message) > messageTime(existing)
      ? message
      : existing)
  }
  return [...byId.values()].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0) || messageTime(a) - messageTime(b))
}

// 房间带写入版本（store 的乐观并发版本）。快照和实时事件会乱序到达：
// 版本更旧的那份只补消息，不覆盖字段——否则先发的请求后到，界面会退回旧状态。
export const roomIsStale = (incoming, local) => {
  const next = Number(incoming?.version)
  const current = Number(local?.version)
  return Number.isFinite(next) && Number.isFinite(current) && next < current
}

export const mergeRoomSnapshot = (localRooms, freshRooms) => {
  const byId = new Map((localRooms ?? []).map(room => [room.id, room]))
  return (freshRooms ?? []).map(fresh => {
    const local = byId.get(fresh.id)
    if (local === undefined) return fresh
    const messages = mergeMessages(fresh.messages, local.messages)
    // 旧的快照：字段用手里更新过的，只补消息。
    return roomIsStale(fresh, local) ? { ...local, messages } : { ...fresh, messages }
  })
}

export function createStore() {
  let state = EMPTY
  const failureText = fallback => (state.error === null || state.error === undefined ? fallback : humanErrorText(state.error, fallback))
  let source = null
  let runtimeTimer = null
  let stopped = false
  let launched = false
  const seen = new Set()
  const listeners = new Set()

  // 一条 SSE patch 一次通知会把整个界面在同一次渲染里推进几十次；加载时消息成串到达，
  // React 的嵌套更新上限就是这么撞到的。状态照旧立即更新，通知合并到下一帧发一次。
  let notified = null
  const flush = () => {
    notified = null
    for (const listener of listeners) {
      // 一个界面订阅者抛错，不能把已经成功的建房/改名动作倒过来说成失败。
      try {
        listener()
      } catch (error) {
        console.error('[lodge] store listener failed', error)
      }
    }
  }
  const emit = next => {
    state = next
    if (notified !== null) return
    // 窗口在后台时 rAF 不跑；通知（桌面的未读/提醒）不能跟着停，就退回定时器。
    notified = typeof globalThis.requestAnimationFrame === 'function' && globalThis.document?.hidden !== true
      ? globalThis.requestAnimationFrame(flush)
      : setTimeout(flush, 0)
  }
  const patch = next => emit({ ...state, ...next })
  const lastSeq = () => Math.max(0, ...state.rooms.flatMap(room => room.messages.map(message => message.seq ?? 0)))
  const rememberedRoom = () => {
    try {
      return globalThis.localStorage?.getItem('lodge.activeRoom') ?? null
    } catch {
      return null
    }
  }
  const rememberRoom = id => {
    try {
      globalThis.localStorage?.setItem('lodge.activeRoom', id)
    } catch {
      // 隐私模式或禁用存储时只影响下次落在哪个房间，不影响使用。
    }
  }

  const acceptMessage = message => {
    if (seen.has(message.id)) return
    seen.add(message.id)
    const rooms = state.rooms.map(room => (
      room.id === message.roomId
        ? {
          ...room,
          // 按消息时间排；seq 只是本地落库顺序，流式占位和最终消息会乱序。
          messages: [...room.messages, message].sort((a, b) => (
            (a.ts ?? 0) - (b.ts ?? 0) || (a.seq ?? 0) - (b.seq ?? 0)
          )),
        }
        : room
    ))
    patch({ rooms })
  }

  const acceptPatch = message => {
    if (!seen.has(message.id)) {
      acceptMessage(message)
      return
    }
    const rooms = state.rooms.map(room => (
      room.id === message.roomId
        ? { ...room, messages: room.messages.map(item => (item.id === message.id ? { ...item, ...message } : item)) }
        : room
    ))
    patch({ rooms })
  }

  const acceptRoom = room => {
    const local = state.rooms.find(item => item.id === room.id)
    // 迟到的事件比手里的旧：整条丢掉，等下一次真正更新的事件。
    if (roomIsStale(room, local)) return
    const known = state.rooms.some(item => item.id === room.id)
    const rooms = known
      ? state.rooms.map(item => (item.id === room.id
        ? {
          ...room,
          brief: room.brief ?? item.brief,
          rounds: room.rounds ?? item.rounds,
          messages: item.messages,
        }
        : item))
      : [...state.rooms, { ...room, messages: [] }]
    const order = new Map(state.rooms.map((item, index) => [item.id, index]))
    rooms.sort((a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999))
    patch({ rooms })
  }

  // 打开一间房时补全它的历史：/api/state 对没打开的房间只给摘要。
  const refreshRoom = async roomId => {
    if (typeof roomId !== 'string' || roomId === '') return
    try {
      const response = await fetch(`/api/rooms/${encodeURIComponent(roomId)}`)
      if (!response.ok) return
      const data = await response.json()
      if (stopped || data?.room?.id !== roomId) return
      for (const message of data.room.messages ?? []) seen.add(message.id)
      const rooms = state.rooms.map(room => {
        if (room.id !== roomId) return room
        // 详情只补消息，不丢已经收到的：服务端只给窗口内的一段，本地可能还握着更早或实时的。
        const messages = mergeMessages(data.room.messages ?? [], room.messages ?? [])
        // 详情请求比手里的实时事件旧：只补历史消息，字段保持更新过的那份。
        if (roomIsStale(data.room, room)) return { ...room, messages }
        return {
          ...room,
          ...data.room,
          messages,
          brief: data.room.brief ?? room.brief,
          rounds: data.room.rounds ?? room.rounds,
        }
      })
      patch({ rooms })
    } catch {
      // 详情取不到就先用摘要渲染；下一次打开或重连还会再取。
    }
  }

  // 断线重连只补消息流，房间状态（阶段、交付）不会重放；重连后取一次快照。
  const refreshRooms = async () => {
    try {
      const open = state.activeId
      const response = await fetch(open === null ? '/api/state' : `/api/state?open=${encodeURIComponent(open)}`)
      if (!response.ok) return
      const data = await response.json()
      if (stopped) return
      const rooms = mergeRoomSnapshot(state.rooms, data.rooms)
      const activeId = state.activeId !== null && rooms.some(room => room.id === state.activeId)
        ? state.activeId
        : (rooms.find(room => !room.archivedAt)?.id ?? null)
      patch({
        rooms,
        roles: data.roles ?? state.roles,
        roomTypes: data.roomTypes ?? state.roomTypes,
        engines: data.engines ?? state.engines,
        enginesIssue: data.enginesIssue ?? state.enginesIssue ?? '',
        profile: data.profile ?? state.profile,
        activeId,
      })
      void refreshRoom(activeId)
    } catch {
      // 下一次重连会再试。
    }
  }

  const connect = () => {
    source?.close()
    const events = new EventSource(`/api/events?since=${lastSeq()}`)
    source = events
    events.addEventListener('open', () => {
      if (stopped) return
      const reconnected = state.phase === 'reconnecting'
      // 重连只恢复连接状态：期间用户操作失败的提示有自己的寿命（几秒自动消失），
      // 不该被一次 SSE 打开顺手抹掉，否则人刚看到的“没保存上”会凭空消失。
      patch({ phase: 'live' })
      if (reconnected) void refreshRooms()
    })
    events.addEventListener('msg', event => {
      if (!stopped) acceptMessage(JSON.parse(event.data))
    })
    events.addEventListener('msg.patch', event => {
      if (!stopped) acceptPatch(JSON.parse(event.data))
    })
    events.addEventListener('room', event => {
      if (!stopped) acceptRoom(JSON.parse(event.data))
    })
    events.addEventListener('profile', event => {
      if (!stopped) patch({ profile: JSON.parse(event.data) })
    })
    events.addEventListener('room.deleted', event => {
      if (stopped) return
      const { id } = JSON.parse(event.data)
      const rooms = state.rooms.filter(room => room.id !== id)
      const visible = rooms.filter(room => !room.archivedAt)
      patch({ rooms, activeId: state.activeId === id ? (visible[0]?.id ?? null) : state.activeId })
    })
    events.addEventListener('error', () => {
      if (!stopped) patch({ phase: state.phase === 'loading' ? 'loading' : 'reconnecting' })
    })
  }

  const lastAtOf = room => (room.messages ?? [])
    .reduce((max, message) => Math.max(max, message.ts ?? 0), 0) || room.completedAt || 0
  const isUnfinished = room => room !== null && room !== undefined && room.lodge !== true
    && (room.state === 'active' || room.state === 'paused')

  // /api/health 回答的是模型服务连上没有；Lodge 自己没响应时状态在请求这一层就断了。
  const readRuntime = async () => {
    try {
      const health = await fetch('/api/health')
      if (!health.ok) return { ok: false, error: `HTTP ${health.status}` }
      return (await health.json()).runtime ?? null
    } catch {
      return { ok: false, error: 'Lodge 服务没有响应' }
    }
  }
  const runtimeChanged = (before, after) => (before?.ok ?? null) !== (after?.ok ?? null)
    || String(before?.error ?? '') !== String(after?.error ?? '')

  // 模型服务断了会自己连回来；横幅不能只在打开页面时查一次，否则连上了还挂着旧话。
  const watchRuntime = () => {
    if (runtimeTimer !== null) return
    runtimeTimer = setInterval(async () => {
      if (stopped) return
      const runtime = await readRuntime()
      if (!stopped && runtimeChanged(state.runtime, runtime)) patch({ runtime })
    }, 20_000)
  }

  const load = async () => {
    try {
      const response = await fetch('/api/state')
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const data = await response.json()
      const runtime = await readRuntime()
      for (const room of data.rooms) for (const message of room.messages) seen.add(message.id)
      if (stopped) return
      const visible = data.rooms.filter(room => !room.archivedAt)
      const known = visible.some(room => room.id === state.activeId)
      const remembered = rememberedRoom()
      const rememberedRecord = visible.find(room => room.id === remembered) ?? null
      const lodgeRoom = visible.find(room => room.lodge === true) ?? null
      const unfinished = visible
        .filter(room => isUnfinished(room))
        .sort((a, b) => lastAtOf(b) - lastAtOf(a))
      // 第一次打开：有未完成的房就回房（先看上次那间），否则落在 Lodge。
      const launchId = isUnfinished(rememberedRecord)
        ? rememberedRecord.id
        : (unfinished[0]?.id ?? lodgeRoom?.id ?? visible[0]?.id ?? null)
      const activeId = launched
        ? (known ? state.activeId : (rememberedRecord?.id ?? visible[0]?.id ?? null))
        : launchId
      launched = true
      emit({
        ...state,
        phase: 'ready',
        rooms: mergeRoomSnapshot(state.rooms, data.rooms),
        roles: data.roles,
        roomTypes: data.roomTypes ?? [],
        engines: data.engines ?? [],
        enginesIssue: data.enginesIssue ?? '',
        profile: data.profile ?? state.profile,
        runtime,
        activeId,
        error: null,
      })
      connect()
      watchRuntime()
      // 快照只带每间房的最近几条：打开的那间要按需补详情，否则首屏会是半空的。
      if (activeId !== null) void refreshRoom(activeId)
    } catch (error) {
      if (!stopped) patch({ phase: 'error', error: String(error?.message ?? error) })
    }
  }

  const post = async (path, body) => {
    try {
      // 桌面版把写操作交给主进程带上一次性令牌；浏览器调试仍走本机 HTTP。
      const bridge = globalThis.lodge?.request
      const response = typeof bridge === 'function'
        ? await bridge(path, body).then(result => ({
          ok: result?.ok === true,
          status: Number(result?.status ?? 0),
          json: async () => result?.body ?? {},
        }))
        : await fetch(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      if (!response.ok) {
        const detail = await response.json().catch(() => ({}))
        throw new Error(detail.error ?? `HTTP ${response.status}`)
      }
      patch({ error: null })
      return await response.json()
    } catch (error) {
      patch({ error: String(error?.message ?? error) })
      return null
    }
  }

  const get = async path => {
    try {
      const response = await fetch(path)
      if (!response.ok) {
        const detail = await response.json().catch(() => ({}))
        throw new Error(detail.error ?? `HTTP ${response.status}`)
      }
      return await response.json()
    } catch (error) {
      patch({ error: String(error?.message ?? error) })
      return null
    }
  }

  const activeRoom = () => state.rooms.find(room => room.id === state.activeId)

  const swapBodyIn = async (roomId, memberId, engine, spec = {}) => {
    // 只换引擎：模型由引擎自己决定，不让界面传进来。
    const data = await post(`/api/rooms/${roomId}/swap-body`, { memberId, engine, ...spec })
    if (data?.room === undefined) return { ok: false, error: failureText('没能保存') }
    // 不假设这块面板一定属于当前选中的房间。
    if (data.room.id === state.activeId) acceptRoom(data.room)
    return { ok: true, room: data.room }
  }

  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => state,
    start: () => {
      stopped = false
      void load()
    },
    disconnect: () => {
      stopped = true
      source?.close()
      source = null
      if (runtimeTimer !== null) {
        clearInterval(runtimeTimer)
        runtimeTimer = null
      }
      seen.clear()
    },
    select: activeId => {
      rememberRoom(activeId)
      const result = patch({ activeId })
      // 摘要里只有最近一段；打开的那间房立刻取全量历史。
      void refreshRoom(activeId)
      return result
    },
    // 一次动作失败要让人看见，不能点了没反应；下一条成功加载会把它清掉。
    notice: text => patch({ error: String(text ?? '') === '' ? null : String(text) }),
    clearError: () => patch({ error: null }),
    // 打开的房间先给一段消息；“加载更早”把窗口翻倍，服务端按同一份过滤再给一段。
    loadEarlier: async (roomId = state.activeId) => {
      const local = state.rooms.find(room => room.id === roomId)
      if (local === undefined) return null
      const current = Number(local.window?.messages ?? 0) || 400
      const next = Math.min(5000, Math.max(current * 2, 800))
      const data = await get(`/api/rooms/${encodeURIComponent(roomId)}?messages=${next}`)
      if (data?.room?.id !== roomId) return null
      for (const message of data.room.messages ?? []) seen.add(message.id)
      const messages = mergeMessages(data.room.messages ?? [], local.messages ?? [])
      const rooms = state.rooms.map(room => (room.id === roomId
        ? { ...room, messages, window: data.room.window ?? room.window }
        : room))
      patch({ rooms })
      return data.room
    },
    send: async (text, options = {}) => {
      // 所有房间都走同一条入口；主持决定开房时，响应里带着新房间，界面跟着进去。
      const data = await post(`/api/rooms/${state.activeId}/messages`, {
        text,
        ...(Array.isArray(options.mentions) && options.mentions.length > 0 ? { mentions: options.mentions } : {}),
        ...(Array.isArray(options.attachments) && options.attachments.length > 0 ? { attachments: options.attachments } : {}),
      })
      if (data === null) return { ok: false, error: failureText('没发出去') }
      if (data?.createdRoom?.id !== undefined && data.createdRoom.id !== null) {
        await load()
        rememberRoom(data.createdRoom.id)
        patch({ activeId: data.createdRoom.id })
      }
      return data
    },
    // 当前用户资料是全局的：改名后所有房间和成员立即读到同一份。
    saveProfile: async input => {
      const data = await post('/api/profile', input)
      if (data?.profile !== undefined) patch({ profile: data.profile })
      await refreshRooms()
      return data
    },
    emailSettings: async () => {
      const data = await get('/api/settings/email')
      return data?.settings ?? null
    },
    saveEmailSettings: async input => {
      const data = await post('/api/settings/email', input)
      if (data?.settings === undefined) return { ok: false, error: state.error ?? '没保存上' }
      return { ok: true, settings: data.settings }
    },
    clearEmailSettings: async () => {
      const data = await post('/api/settings/email', { action: 'clear' })
      if (data?.settings === undefined) return { ok: false, error: state.error ?? '没断开' }
      return { ok: true, settings: data.settings }
    },
    testEmail: async input => {
      const data = await post('/api/settings/email', { action: 'test', ...input })
      if (data?.to === undefined) return { ok: false, error: state.error ?? '没发出去' }
      return { ok: true, to: data.to, id: data.id ?? '' }
    },
    // 已交付的工作室：不重回填表，直接把这句话变成下一轮的目标。
    startRound: async (text, options = {}) => {
      const roomId = options.roomId ?? state.activeId
      const data = await post(`/api/rooms/${roomId}/rounds`, {
        text,
        ...(typeof options.projectId === 'string' && options.projectId !== '' ? { projectId: options.projectId } : {}),
        ...(Array.isArray(options.attachments) && options.attachments.length > 0 ? { attachments: options.attachments } : {}),
        ...(options.plan !== null && typeof options.plan === 'object' ? { plan: options.plan } : {}),
      })
      if (data?.room?.id !== undefined && data.room.id !== null) {
        await load()
        rememberRoom(data.room.id)
        patch({ activeId: data.room.id })
      }
      return data
    },
    // 旧轮只读：按轮取回它自己的消息，不碰当前轮。
    loadRound: (roomId, roundId) => get(`/api/rooms/${roomId}/rounds/${roundId}`),
    // 附件先上传，再随消息发送；图片在消息里显示缩略图，文本文件把正文带给模型。
    uploadAttachment: async file => {
      try {
        const response = await fetch(`/api/attachments?name=${encodeURIComponent(file?.name ?? 'file')}`, {
          method: 'POST',
          headers: { 'content-type': file?.type || 'application/octet-stream' },
          body: file,
        })
        const data = await response.json().catch(() => null)
        if (!response.ok || data?.attachment === undefined) {
          return { ok: false, error: data?.error ?? '这个文件没能传上去' }
        }
        return { ok: true, attachment: { ...data.attachment, title: data.attachment.title ?? file.name } }
      } catch {
        return { ok: false, error: '这个文件没能传上去' }
      }
    },
    markRead: () => post(`/api/rooms/${state.activeId}/read`, {}),
    holdMember: (roomId, memberId, held) => post(`/api/rooms/${roomId}/hold`, { memberId, held }),
    cancelQueued: queueId => post(`/api/rooms/${state.activeId}/cancel-queue`, { queueId }),
    steerQueued: queueId => post(`/api/rooms/${state.activeId}/steer`, { queueId }),
    answerDecision: async (decisionId, optionId, text = '') => {
      const data = await post(`/api/rooms/${state.activeId}/decision`, {
        decisionId,
        optionId,
        ...(typeof text === 'string' && text.trim() !== '' ? { text } : {}),
      })
      if (data?.room !== undefined) acceptRoom(data.room)
      return data
    },
    humanChoice: (stage, choice, note = '') => post(`/api/rooms/${state.activeId}/human-choice`, { stage, choice, note }),
    rework: (stage, note) => post(`/api/rooms/${state.activeId}/rework`, { stage, note }),
    approveContract: revision => post(`/api/rooms/${state.activeId}/approve-contract`, { revision }),
    // 人看过已交付的结果之后要求退回：已交付的房间会重新打开。
    rewind: (stage, note) => post(`/api/rooms/${state.activeId}/rewind`, { stage, note }),
    retry: (stage, note) => post(`/api/rooms/${state.activeId}/retry`, { stage, note }),
    // 边界外的网站：加进这间房的边界（带理由）；重试由界面在同一动作里接着发起。
    allowSite: (host, reason, stage) => post(`/api/rooms/${state.activeId}/allow-site`, { host, reason, stage }),
    continueChat: note => post(`/api/rooms/${state.activeId}/chat-continue`, { note }),
    resumeChat: () => post(`/api/rooms/${state.activeId}/chat-resume`, {}),
    // 讨论有了结论：同一间房进入执行。没有表单，交接由平台物化。
    executeRoom: async (id, conclusionId = '', options = {}) => {
      const data = await post(`/api/rooms/${id}/execute`, {
        conclusionId,
        ...(options.handoffBriefReviewed === true ? { handoffBriefReviewed: true } : {}),
      })
      if (data?.room === undefined) return { ok: false, error: failureText('这间房没能进入执行') }
      acceptRoom(data.room)
      try { await load() } catch {}
      return { ok: true, room: data.room }
    },
    resumeRoom: () => post(`/api/rooms/${state.activeId}/resume`, {}),
    interruptRoom: () => post(`/api/rooms/${state.activeId}/interrupt`, {}),
    verify: stage => post(`/api/rooms/${state.activeId}/verify`, { stage }),
    decideApproval: (id, decision) => post(`/api/rooms/${state.activeId}/approvals`, { id, decision }),
    answerCard: (memberId, requestId, message) => post(`/api/rooms/${state.activeId}/answer-card`, { memberId, requestId, message }),

    createRoom: async (goal, answers = {}) => {
      // 界面新建的工作室：合同由人看过再开始；评测/脚本房间不经过这条路径。
      const data = await post('/api/rooms', { goal, approval: 'human', ...answers })
      if (data?.room === undefined) return { ok: false, error: failureText('房间没能建起来') }
      // 房间已经建好了：先把返回的房间放进列表；后面这次全量刷新失败，不能再倒过来说“没建起来”。
      acceptRoom(data.room)
      rememberRoom(data.room.id)
      patch({ activeId: data.room.id })
      try {
        await load()
      } catch {}
      return { ok: true, room: data.room, warning: data.warning ?? null }
    },
    setRoomPolicy: async (id, policy) => {
      const data = await post(`/api/rooms/${id}/permissions`, { policy })
      if (data?.room === undefined) return { ok: false, error: failureText('权限没能保存') }
      await load()
      return { ok: true, room: data.room }
    },
    // 外部事件：开启是幂等的；地址只在开启/换地址时回来，界面不存钥匙。
    roomWebhook: async (id, action) => {
      const data = await post(`/api/rooms/${id}/webhook`, { action })
      if (data === null || typeof data?.enabled !== 'boolean') return { ok: false, error: failureText('没能改外部事件') }
      return { ok: true, enabled: data.enabled, path: data.path ?? null }
    },
    renameRoom: async (id, name) => {
      const data = await post(`/api/rooms/${id}/rename`, { name })
      if (data?.room === undefined) return { ok: false, error: failureText('名字没能改过来') }
      await load()
      return { ok: true, room: data.room }
    },
    archiveRoom: async (id, archived = true) => {
      const data = await post(`/api/rooms/${id}/archive`, { archived })
      if (data?.room === undefined) {
        return { ok: false, error: failureText(archived ? '没能归档' : '没能取消归档') }
      }
      await load()
      return { ok: true, room: data.room }
    },
    deleteRoom: async id => {
      const data = await post(`/api/rooms/${id}/delete`, {})
      if (data?.id === undefined) return { ok: false, error: failureText('没能删除') }
      await load()
      return { ok: true, id: data.id }
    },
    addMember: async (name, role, engine, spec = {}) => {
      const data = await post(`/api/rooms/${state.activeId}/add-member`, { name, role, engine, ...spec })
      if (data?.room === undefined) return { ok: false, error: failureText('没能添加成员') }
      acceptRoom(data.room)
      return { ok: true, room: data.room }
    },
    removeMember: async memberId => {
      const data = await post(`/api/rooms/${state.activeId}/remove-member`, { memberId })
      if (data?.room === undefined) return { ok: false, error: failureText('没能移除成员') }
      acceptRoom(data.room)
      return { ok: true, room: data.room }
    },
    swapBodyIn,
    swapBody: (memberId, engine, spec = {}) =>
      swapBodyIn(state.activeId, memberId, engine, spec),
    activeRoom,
    readArtifact: (roomId, path) => get(`/api/rooms/${roomId}/artifact?path=${encodeURIComponent(path)}`),
    workspaceMemory: async path => {
      const data = await get(`/api/workspace/memory?path=${encodeURIComponent(path)}`)
      return Array.isArray(data?.entries) ? data.entries : null
    },
    reviewWorkspaceMemory: async (path, memoryId, decision) => {
      const data = await post('/api/workspace/memory/review', { path, memoryId, decision })
      return Array.isArray(data?.entries) ? data.entries : null
    },
    forgetMemory: async () => {
      const data = await post(`/api/rooms/${state.activeId}/memory/opt-out`, {})
      if (data?.room === undefined) return { ok: false }
      acceptRoom(data.room)
      return { ok: true }
    },
    createPromise: async input => {
      const data = await post(`/api/rooms/${state.activeId}/promise`, input)
      if (data?.room !== undefined) acceptRoom(data.room)
      return data
    },
    updatePromise: async input => {
      const data = await post(`/api/rooms/${state.activeId}/promise-update`, input)
      if (data?.room === undefined) return { ok: false, error: state.error ?? '没保存上' }
      acceptRoom(data.room)
      return { ok: true, room: data.room }
    },
    runPromise: () => post(`/api/rooms/${state.activeId}/promise-run`, {}),
    refresh: load,
  }
}

export function useStore(store) {
  return useSyncExternalStore(store.subscribe, store.getSnapshot)
}
