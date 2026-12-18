import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { fstatSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createCrewPorts } from './crew/crew-ports.js'
import { setGatePlatformEnv } from './crew/gate/tool.js'
import { createLiveRooms } from './crew/rooms/live/live.js'
import { createRoomScheduler } from './crew/rooms/scheduler.js'
import { ensureLodgeRoom } from './crew/rooms/lodge.js'
import { acquireDataLock } from './crew/lock.js'
import { presentRoom } from './crew/presentation.js'
import { roundSummaryOf } from './crew/rounds/record.js'
import { reconcileRounds } from './crew/rounds/recovery.js'
import { createCrewService } from './crew/service.js'
import { openPath } from './system-open.js'
import { createHttpHandler } from './http.js'
import { collectWorkspaceGarbage } from './crew/workspace/gc.js'
import { ROLES, validateRoster } from './crew/roster.js'
import { assertLivePort, assertRuntimePort } from './crew/runtime-port.js'
import { compactAssignments } from './crew/assignment-history.js'
import { createStore } from './crew/store.js'
import { createBaseClient } from './base.js'
import { createSkillPackGate, ensureRoleSkillPacks } from './skill-packs.js'
import { ensureBrowserMcp } from './browser-mcp.js'
import { studioFindings } from './crew/rooms/studio/runtime/state-guard.js'
import { ensureDesktopMcp } from './desktop-mcp.js'
import { clearLodgeBaseResources, shouldClearBaseOnFresh } from './base-gc.js'
import { createEngine } from './engine.js'
import { readBaseCursor, rememberBaseCursor } from './crew/base-cursor.js'
import { chooseDirectory, chooseFile } from './system-dialog.js'
import { instanceIdOf } from './crew/instance-id.js'
import { recoverMessages } from './crew/recovery.js'
import { pruneBackups, snapshotDatabase, snapshotMemory } from './crew/data-recovery.js'
import { createStudioAutoAcceptor } from './crew/rooms/studio/runtime/auto-accept.js'
import { createListenerWatch, rebuildOnce } from './listener-watch.js'
import { captureListenerReport } from './listener-report.js'
import { createReconciler } from './crew/rooms/studio/runtime/reconcile.js'
import { DEFAULT_LODGE_PORT } from '../shared/ports.js'

// 唯一的装配点：配置、存储、引擎、房间和 HTTP 都从这里注入。
// 进程入口只负责 listen、信号和退出，不再自己读状态或创建 Agent。
export const createLodgeApp = async ({ root, env = process.env, onListenerLost = null } = {}) => {
  validateRoster(ROLES)
  const dataDir = env.CREW_DATA_DIR === undefined ? join(root, '.data') : resolve(env.CREW_DATA_DIR)
  const releaseLock = acquireDataLock(dataDir)
  try {
    return await buildApp({ root, env, dataDir, releaseLock, onListenerLost })
  } catch (error) {
    releaseLock()
    throw error
  }
}

const buildApp = async ({ root, dataDir, env, releaseLock, onListenerLost = null }) => {
  // 桌面版由 Electron 主进程代理写操作；令牌只活在进程内，不写环境、不上日志。
  // 桌面版自己生成；`npm run dev` 由 dev 脚本生成一个并同时交给 Vite 代理，
  // 这样开发态和桌面态是同一种边界，不再有“开发时写操作完全没令牌”的缺口。
  const actionToken = typeof env.LODGE_ACTION_TOKEN === 'string' && env.LODGE_ACTION_TOKEN !== ''
    ? env.LODGE_ACTION_TOKEN
    : (env.LODGE_DESKTOP === '1' ? randomUUID() : null)
  // 基座地址也走这一份 env：测试用临时实例时不能悄悄连到开发者正在跑的基座，
  // 更不能在空数据目录启动时去清那台基座上的成员和群。
  const baseClient = createBaseClient({ baseUrl: env.CREW_BASE_URL })
  // 实例身份只由数据目录决定：同一个目录重启、清空数据后才认得出哪些基座资源是自己的。
  const instanceId = instanceIdOf(dataDir)
  const clients = new Set()
  let service = null
  let progressWriter = null
  let autoAccept = null
  let snapshotTimer = null
  let gcTimer = null
  let stopped = false

  const send = (res, event, payload, id) => {
    res.write(`${id === undefined ? '' : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
  }
  const broadcast = (event, payload, id) => {
    for (const client of clients) send(client, event, payload, id)
  }

  // schema 校验前先对旧库做快照；CLI 恢复也用同一份快照格式。
  try {
    const file = snapshotDatabase({ dataDir, reason: 'startup', keep: 10 })
    if (file !== null) console.log(`store snapshot: ${file}`)
  } catch (error) {
    console.warn(`store snapshot failed: ${error?.message ?? error}`)
  }
  try {
    const dir = snapshotMemory({ dataDir, reason: 'startup', keep: 10 })
    if (dir !== null) console.log(`memory snapshot: ${dir}`)
  } catch (error) {
    console.warn(`memory snapshot failed: ${error?.message ?? error}`)
  }

  const store = createStore({ dataDir, emit: broadcast, roundGuard: studioFindings })
  compactAssignments(store)

  // 补齐“transcript 已 fsync、SQLite 还没写”的崩溃窗口；库仍是唯一真相。
  try {
    const recovered = recoverMessages(store)
    if (recovered.recovered > 0 || recovered.events > 0) {
      console.log(`recovered ${recovered.recovered} messages and ${recovered.events} events from room logs`)
    }
    if (recovered.roomsWithoutTranscript.length > 0) {
      console.warn(`transcript unavailable: ${recovered.roomsWithoutTranscript.join(', ')}`)
    }
  } catch (error) {
    console.warn(`message recovery failed: ${error?.message ?? error}`)
  }

  const compactHistory = () => {
    let activities = 0
    let events = 0
    let items = 0
    const projects = store.pruneOrphanProjects?.() ?? 0
    if (projects > 0) console.log(`history compacted: ${projects} orphan projects`)
    for (const room of store.readRooms()) {
      if (room.demo === true) continue
      activities += store.pruneActivityMessages(room.id, { keep: 2000 })
      events += store.pruneEvents(room.id, { keep: 5000 })
      // 收尾的作业记录同样有上界：以前只有消息和事件会被裁剪，work_item 一直在长。
      items += store.pruneWorkItems?.(room.id, { keep: 500 }) ?? 0
      store.pruneFrames?.(room.id, { keep: 20_000 })
    }
    if (activities > 0 || events > 0 || items > 0) console.log(`history compacted: ${activities} steps, ${events} events, ${items} work items`)
  }

  const snapshotNow = reason => {
    try {
      compactHistory()
      mkdirSync(join(dataDir, 'backups'), { recursive: true })
      const file = join(dataDir, 'backups', `crew-${Date.now()}-${reason}.db`)
      store.backup(file)
      pruneBackups(dataDir, 10)
      snapshotMemory({ dataDir, reason, keep: 10 })
    } catch (error) {
      console.warn(`store backup failed: ${error?.message ?? error}`)
    }
  }
  compactHistory()
  // 基座资源按实例归属回收：本实例盖过章、且当前房间没有引用的 bot/群才删。
  // 没有归属的旧资源不猜；确认没有别的实例后，用 LODGE_CLEAR_BASE_ON_FRESH=1 启动一次
  // （或 npm run gc:base -- --apply --force）按旧规则清一次。
  if (instanceId !== '') {
    try {
      const rooms = store.readRooms()
      const legacy = shouldClearBaseOnFresh({ fresh: store.fresh, rooms, env })
      const cleared = await clearLodgeBaseResources(baseClient, { env, instanceId, rooms, legacy })
      if (cleared.bots > 0 || cleared.groups > 0) {
        console.log(`base cleared: ${cleared.groups} groups, ${cleared.bots} bots（本实例${legacy ? '，含无归属旧资源' : ''}）`)
      }
      if (cleared.failures.length > 0) {
        console.warn(`base clear left ${cleared.failures.length} items: ${cleared.failures.slice(0, 3).join('；')}`)
      }
    } catch (error) {
      console.warn(`base clear failed: ${error?.message ?? error}`)
    }
  }
  snapshotTimer = setInterval(() => snapshotNow('periodic'), 6 * 60 * 60 * 1000)
  snapshotTimer.unref?.()

  // 房间事件和 /api/state 用同一份投影；UI 只消费 needsYou/独立性文案。
  // 投影只需要最近一段历史（判定注意力、行内状态、最终交付都在尾部），不读全部：
  // 默认 5000 条是页面用量的上限，不是每次事件都该付的成本。
  const PRESENT_MESSAGES = 400
  const present = room => {
    const events = store.readEvents(room.id, 5000)
    return {
      ...presentRoom(room, store.readRecentMessages(room.id, PRESENT_MESSAGES), store.readAssignments(room.id, { limit: 500 }), events),
      rounds: store.readWorkRounds(room.id).map(roundSummaryOf),
    }
  }

  const emit = (event, payload, id) => {
    if (event === 'room' && payload !== null && typeof payload?.id === 'string') {
      payload = present(payload)
      autoAccept?.accept(payload)
      progressWriter?.(payload)
      broadcast(event, payload, id)
      return
    }
    broadcast(event, payload, id)
  }

  // 游标落在 Lodge 自己的数据目录：只有这里知道「上次读到哪」该写去哪里。
  const engine = assertRuntimePort(createEngine({
    client: baseClient,
    cursor: { read: readBaseCursor, remember: rememberBaseCursor },
    instanceId,
  }))

  reconcileRounds({ store, emit })
  store.reclaimWork?.()
  // 启动时握一次手：后台旧了或没起来，第一时间留在日志里，不等第一次建房才暴露。
  void engine.readiness?.().then(ready => {
    if (ready?.state !== undefined && ready.state !== 'ok') {
      console.warn(`[lodge] 后台就绪检查：${ready.state}${ready.detail === undefined ? '' : `（${ready.detail}）`}`)
    }
  }).catch(() => {})
  // 附件走基座自己的库；图片能被原生视觉模型看见，文件保留路径和文本正文。
  const baseForAttachments = baseClient
  // 基座可能比 Lodge 晚起来；失败不能把整次进程判死，建房时再试一次。
  const ensureSkillPacks = createSkillPackGate({
    ensure: () => ensureRoleSkillPacks({ client: baseForAttachments, root }),
    log: message => console.warn(`[lodge] ${message}`),
  })
  await ensureSkillPacks()

  const ports = createCrewPorts({
    memoryRoot: join(dataDir, 'memory'),
    skillPacks: { ensure: ensureSkillPacks },
    browserMcp: { ensure: () => ensureBrowserMcp(engine) },
    desktopMcp: { ensure: () => ensureDesktopMcp(engine) },
    attachments: baseForAttachments,
    // 证明/反例由基座在边界里跑；Lodge 自己不再 spawn agent 命令。
    runSandboxed: payload => baseForAttachments.runSandboxed(payload),
    // 工作副本的 git 也走基座：目录和参数由产品给，限制和进程树在基座。
    runGitSync: payload => baseForAttachments.runGitSync(payload),
    // 截图渲染由基座登记的执行者跑；产品只说截哪份、放哪里。
    capture: payload => baseForAttachments.capture(payload),
    // 渲染能力也由基座声明：产品把路径转进成员环境，不自己实现渲染。
    render: () => baseForAttachments.renderInfo(),
    // 复核前的自动预览也用同一个渲染器：SVG 交付先渲成图再给验收员。
    renderSvg: payload => baseForAttachments.renderSvg(payload),
    // 图片审计和渲染同一份事实：PNG 解码、颜色/对比度/空白由基座算。
    auditPng: payload => baseForAttachments.auditPng(payload),
    // 成员工具要调基座的浏览器渲染入口，地址随环境交进去。
    baseUrl: baseForAttachments.baseUrl,
  })
  // 判定工具进程的基座地址由平台注入，不从成员可写的 .lodge/env 读。
  setGatePlatformEnv({ LODGE_BASE_URL: ports.baseUrl })
  // progress.md 是给人看的镜像：每次房间事件都写一遍 + fsync 没必要，合并到 1.5 秒一次。
  let progressTimer = null
  let progressPending = null
  const flushProgress = () => {
    progressTimer = null
    const room = progressPending
    progressPending = null
    if (room === null) return
    try {
      ports.roomFiles.writeProgress(room, store.readRecentMessages(room.id, PRESENT_MESSAGES))
    } catch (error) {
      console.warn(`[lodge] 进度文件没有写入：${error?.message ?? error}`)
    }
  }
  progressWriter = room => {
    progressPending = room
    if (progressTimer !== null) return
    progressTimer = setTimeout(flushProgress, 1_500)
    progressTimer.unref?.()
  }

  const live = createLiveRooms({ store, engine, emit, ports })
  // 房型引擎直接调这些方法；缺了就在启动时说清楚，不等真实房间跑到一半报一条“服务错误”。
  assertLivePort(live)
  service = createCrewService({
    store,
    engine,
    live,
    emit,
    roles: ROLES,
    ports,
    attachments: baseForAttachments,
  })
  autoAccept = createStudioAutoAcceptor({
    accept: (room, stage) => service.roomRequest(room.id, 'accept', {
      method: 'POST',
      readBody: async () => ({ stage }),
    }),
    onError: (room, stage, error) => {
      console.warn(`[lodge] 自动确认阶段失败：${error?.message ?? error}`)
      try {
        store.appendMessage(room.id, {
          kind: 'system',
          text: `这一步还没能自动确认：${String(error?.message ?? error).slice(0, 200)}`,
        })
      } catch {}
    },
  })

  // 所有阶段都已通过、只差收尾的轮次，启动时补一次交付。
  try {
    const completed = service.reconcileCompletion()
    if (completed > 0) console.log(`[lodge] 收到结果后补交付：${completed} 轮`)
  } catch (error) {
    console.warn(`[lodge] 启动补交付失败：${error?.message ?? error}`)
  }

  // 持久 timer 到点后进房间 inbox，再由单 worker 处理；审批超时也从这里恢复。
  const scheduler = createRoomScheduler({ store, live })
  const runWorkspaceGc = () => {
    try {
      const result = collectWorkspaceGarbage({ store, workspace: ports.workspace, files: ports.files })
      if (result.pruned > 0 || result.orphans > 0 || result.rewound > 0 || result.temp > 0) {
        console.log(`workspace gc: pruned ${result.pruned} members, removed ${result.orphans} orphan dirs, pruned ${result.rewound} rewind branches, removed ${result.temp} temp proof copies`)
      }
    } catch (error) {
      console.warn(`workspace gc failed: ${error?.message ?? error}`)
    }
  }
  void runWorkspaceGc()
  gcTimer = setInterval(runWorkspaceGc, 6 * 60 * 60 * 1000)
  gcTimer.unref?.()
  // 卡住的房间不写库，写点上的不变量看不到它：定期拿平台的账对一遍世界（回合、动静、盘上的副本）。
  const reconciler = createReconciler({ store })
  const reconcileTimer = setInterval(() => { reconciler.audit() }, 60_000)
  reconcileTimer.unref?.()

  const handler = createHttpHandler({
    root,
    service,
    store,
    clients,
    send,
    chooseDirectory,
    chooseFile,
    openPath,
    actionToken,
  })
  // 监听器有一个明确的所有者：这里的 server 变量。重建时换一个新对象，
  // 不在已经坏掉的句柄上再 listen 一次。
  let server = http.createServer(handler)
  const currentServer = () => server
  const port = Number(env.CREW_PORT ?? DEFAULT_LODGE_PORT)
  // 监听消失时进程往往还活着：房间照跑、界面全白。自检发现连续连不上时，先拍现场、再重建；
  // 重建也起不来就交回入口退出——不留下一个不响应的进程。
  let rebinding = false
  // 重建的自证用一次真实 HTTP：能连上、并且答“我是 Lodge”。
  const verifyPing = async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(2_000) })
      if (!response.ok) return false
      const body = await response.json().catch(() => null)
      return body?.server === 'lodge'
    } catch {
      return false
    }
  }
  const rebuild = async () => {
    // 旧 server 先拆干净：长连接不会自己结束，先断开再关，否则 close 永远等不到回调。
    const old = currentServer()
    try { old.closeAllConnections?.() } catch {}
    await new Promise(resolveClose => {
      let done = false
      const finish = () => { if (!done) { done = true; resolveClose() } }
      try { old.close(finish) } catch { finish() }
    })
    const rebuilt = await rebuildOnce({ createServer: () => http.createServer(handler), port, verify: verifyPing })
    if (rebuilt.ok !== true) return { ok: false, error: rebuilt.error ?? '重建失败' }
    server = rebuilt.server
    // 新的 server 也要留下关闭现场的调用栈，方便下一次继续查。
    server.on('close', () => {
      console.error(`[lodge] 监听已关闭（重建后的 server）\n${new Error('server.close').stack ?? ''}`)
    })
    return { ok: true }
  }
  const listenerWatch = createListenerWatch({
    port,
    onLost: () => {
      if (rebinding) return
      rebinding = true
      void (async () => {
        // 先拍现场再重建：重建会把监听状态抹掉，事后就查不出是谁关的。
        await captureListenerReport({ dataDir, port, server: currentServer() }).catch(() => {})
        const rebuilt = await rebuild().catch(error => ({ ok: false, error: String(error?.message ?? error) }))
        const ok = rebuilt.ok === true
        rebinding = false
        if (ok) {
          console.error('[lodge] 监听已重建（换了新的 server 对象）')
          listenerWatch.reset()
          return
        }
        console.error(`[lodge] 监听重建失败：${rebuilt.error ?? '没有原因'}`)
        onListenerLost?.()
      })()
    },
  })
  server.once('listening', () => listenerWatch.start())

  // fd 级看门狗：现场里出现过「server.listening 还是 true、句柄 fd 已经关了或被复用」。
  // 自连探活要两个 30 秒周期才发现；这里每 2 秒问一次内核，连续两次不对就立刻走同一条上报路径。
  let fdSuspect = 0
  let fdChecking = false
  const fdWatch = setInterval(() => {
    const handle = currentServer()._handle
    const fd = handle?.fd
    if (!Number.isInteger(fd) || fd < 0) return
    let broken = false
    try {
      // 内核里还是 socket 也不等于还在监听：现场见过 socket 被 shutdown 成 CLOSED、
      // libuv 句柄 readable/writable 都变 false，而 server.listening 仍是 true。
      broken = !fstatSync(fd).isSocket() || handle.readable === false || handle.writable === false
    } catch (error) {
      broken = error?.code === 'EBADF'
    }
    if (!broken) {
      fdSuspect = 0
      return
    }
    fdSuspect += 1
    if (fdSuspect < 2 || fdChecking) return
    fdSuspect = 0
    fdChecking = true
    // 交给同一条上报路径：先拍现场（现在会带 fd 的内核状态），再重建。
    void Promise.resolve(listenerWatch.tick()).finally(() => { fdChecking = false })
  }, 2_000)
  fdWatch.unref?.()

  const ensureLodge = async attempt => {
    if (stopped) return
    try {
      await ensureLodgeRoom({ store, engine, live, workspace: ports.workspace, emit })
    } catch (error) {
      console.warn(`[lodge] Lodge 房间没有准备好：${error?.message ?? error}`)
      const delay = Math.min(2000 * 2 ** Math.min(attempt, 5), 60_000)
      setTimeout(() => { void ensureLodge(attempt + 1) }, delay).unref?.()
    }
  }

  const start = async () => {
    if (stopped) return
    // 先把房间接上，再让调度器领活；否则租约可能在 attach 前被领走并当成处理完。
    try {
      await live.start()
    } catch (error) {
      console.warn(`[lodge] 房间连接没有启动：${error?.message ?? error}`)
    }
    scheduler.start()
    await ensureLodge(0)
  }

  const stop = async () => {
    if (stopped) return
    stopped = true
    listenerWatch.stop()
    clearInterval(fdWatch)
    clearInterval(reconcileTimer)
    if (snapshotTimer !== null) clearInterval(snapshotTimer)
    if (gcTimer !== null) clearInterval(gcTimer)
    scheduler.stop()
    for (const client of clients) {
      try { client.end() } catch {}
    }
    clients.clear()
    await new Promise(resolve => {
      const closing = currentServer()
      if (!closing.listening) return resolve()
      closing.close(() => resolve())
      closing.closeAllConnections?.()
    })
    releaseLock()
  }

  return {
    // 入口在启动时拿一次 listen、之后只用它做诊断；重建后这里读到的是当前那个。
    get server() { return server },
    store, service, dataDir, port, actionToken, start, stop, listenerWatch,
  }
}
