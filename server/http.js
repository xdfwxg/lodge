import { existsSync, readFileSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { requestGuard } from './http-guard.js'
import { supportsPicker } from './system-dialog.js'
import {
  ATTACHMENT_FILE_MAX_BYTES,
  ATTACHMENT_IMAGE_MAX_BYTES,
  isNativeImage,
} from '../shared/attachments.js'
import { API_ROUTES, matchRoute, routeKey } from './api-contract.js'
import * as log from './crew/log.js'
import { pageAssignments } from './crew/assignment-history.js'
import { presentRoom } from './crew/presentation.js'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
}

const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
// HTML 不进浏览器缓存：每次构建后资源名会变，缓存住旧页面会一直跑旧界面。
const htmlHeaders = { 'content-type': MIME['.html'], 'content-security-policy': CSP, 'cache-control': 'no-store' }

export const STATUS = {
  invalid: 400,
  forbidden: 403,
  not_found: 404,
  method: 405,
  conflict: 409,
  upstream: 502,
  unavailable: 503,
}

export const json = (res, status, body) => {
  const data = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(data) })
  res.end(data)
}

// 响应已经开头（事件流、静态文件或下载）之后不能再写 JSON 头；
// 这时只断掉这一条连接。否则二次 writeHead 会把整个进程带走。
export const fail = (res, error) => {
  const message = String(error?.message ?? error)
  if (res.headersSent || res.writableEnded) {
    if (!res.writableEnded) res.destroy?.()
    return
  }
  if (message === '附件太大') return json(res, 413, { error: '附件太大' })
  return json(res, 500, { error: message })
}

export const respond = (res, result) => {
  if (result.ok === false) {
    return json(res, STATUS[result.reason] ?? 500, {
      error: result.error,
      ...(result.fields === null || typeof result.fields !== 'object' ? {} : result.fields),
    })
  }
  if ('bytes' in result) {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': result.bytes.length })
    return res.end(result.bytes)
  }
  const status = result.created === true ? 201 : result.accepted === true ? 202 : 200
  return json(res, status, result.body)
}

// 动作接口也要返回和房间事件同一份投影；否则前端用原始房间覆盖后会丢掉交付卡。
const withPresentedRoom = (store, result) => {
  const room = result?.body?.room
  if (result?.ok === false || room === null || typeof room !== 'object' || room.kind !== 'room' || typeof room.id !== 'string') {
    return result
  }
  const messages = store.readRecentMessages?.(room.id) ?? store.readMessages?.(room.id) ?? []
  const assignments = store.readAssignments?.(room.id, { limit: 500 }) ?? []
  const events = store.readEvents?.(room.id, 5000) ?? []
  return { ...result, body: { ...result.body, room: presentRoom(room, messages, assignments, events) } }
}

export const readJson = (req, limit = 64 * 1024) => new Promise((resolveBody, reject) => {
  let raw = ''
  req.setEncoding('utf8')
  req.on('data', chunk => {
    raw += chunk
    if (raw.length > limit) {
      reject(new Error('请求体过大'))
      req.destroy()
    }
  })
  req.on('end', () => {
    try {
      resolveBody(raw === '' ? {} : JSON.parse(raw))
    } catch {
      reject(new Error('请求体不是 JSON'))
    }
  })
  req.on('error', reject)
})

const readRaw = (req, limit) => new Promise((resolveBody, reject) => {
  const declared = Number(req.headers['content-length'] ?? 0)
  if (Number.isFinite(declared) && declared > limit) {
    req.resume()
    reject(new Error('附件太大'))
    return
  }
  const chunks = []
  let received = 0
  let settled = false
  req.on('data', chunk => {
    if (settled) return
    received += chunk.length
    if (received > limit) {
      settled = true
      reject(new Error('附件太大'))
      req.destroy()
      return
    }
    chunks.push(chunk)
  })
  req.on('end', () => {
    if (settled) return
    settled = true
    resolveBody(Buffer.concat(chunks))
  })
  req.on('error', error => {
    if (settled) return
    settled = true
    reject(error)
  })
})

const serveStatic = (root, req, res, pathname) => {
  const dist = join(root, 'ui', 'dist')
  if (!existsSync(dist)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('UI 尚未构建：开发时用 npm run dev，或先 npm run build。')
    return
  }
  const wanted = pathname === '/' ? '/index.html' : normalize(pathname)
  const file = join(dist, wanted)
  if (!file.startsWith(dist) || !existsSync(file)) {
    const fallback = join(dist, 'index.html')
    res.writeHead(200, htmlHeaders)
    res.end(readFileSync(fallback))
    return
  }
  const type = MIME[extname(file)] ?? 'application/octet-stream'
  res.writeHead(200, type.startsWith('text/html') ? { ...htmlHeaders, 'content-type': type } : { 'content-type': type })
  res.end(readFileSync(file))
}

// 每个接口只写“怎么答”，路径和方法的清单在 api-contract.js。
// 少写一个处理函数、或者写了表里没有的接口，模块加载时就抛错——不让协议和实现各走各的。
const HANDLERS = {
  'POST /api/webhooks/:roomId/:token': async ({ req, res, params, service }) => (
    respond(res, await service.webhookReceive(params.roomId, params.token, await readJson(req)))
  ),

  'GET /api/state': async ({ req, res, service }) => {
    // 列表默认只给摘要；带上 `?open=` 的那一间给全量（首屏/重连时用）。
    const openRoomId = new URL(req.url ?? '/', 'http://lodge').searchParams.get('open')
    return json(res, 200, await service.state({ openRoomId: openRoomId ?? null }))
  },

  'GET /api/rooms/:roomId': async ({ req, res, params, service }) => {
    const messages = new URL(req.url ?? '/', 'http://lodge').searchParams.get('messages')
    return respond(res, await service.roomState(params.roomId, { messages }))
  },

  'POST /api/engines/check': async ({ req, res, service }) => {
    const body = await readJson(req)
    return respond(res, await service.checkEngines(body?.kinds))
  },

  'POST /api/engines/register': async ({ req, res, service }) => {
    const body = await readJson(req)
    return respond(res, await service.registerEngine({
      id: body?.id,
      path: body?.path,
    }))
  },

  'GET /api/health': async ({ res, service }) => respond(res, await service.health()),

  // 监听自检只问“这个端口后面是不是 Lodge 自己”，不碰基座：基座慢不等于监听没了，
  // 端口被别的进程占住也要看得出来。
  'GET /api/ping': async ({ res }) => json(res, 200, { server: 'lodge' }),

  'POST /api/system/choose-directory': async ({ res, chooseDirectory }) => {
    if (!supportsPicker()) {
      return json(res, 501, { error: '当前系统还不支持从 web 选择目录；请粘贴目录路径' })
    }
    return json(res, 200, await chooseDirectory())
  },

  'POST /api/system/choose-file': async ({ res, chooseFile }) => {
    if (!supportsPicker()) {
      return json(res, 501, { error: '当前系统还不支持从 web 选择程序；请粘贴程序路径' })
    }
    return json(res, 200, await chooseFile())
  },

  'POST /api/system/open-path': async ({ req, res, openPath }) => {
    const body = await readJson(req)
    if (typeof body.path !== 'string' || body.path.trim() === '') {
      return json(res, 400, { error: '缺少路径' })
    }
    await openPath(body.path)
    return json(res, 200, { ok: true })
  },

  'GET /api/events': async ({ req, res, url, service, clients, send }) => {
    const since = Number(req.headers['last-event-id'] ?? url.searchParams.get('since') ?? 0) || 0
    // 先把第一段缺口的消息取出来再开头：取不到就还能如实回一个 500，而不是开一条立刻断的流。
    const first = service.messagesSince(since)
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.write('retry: 2000\n\n')
    let cursor = since
    let batch = first
    // 断线超过一批的量：在同一条流里分块补齐，直到追上再转成交付实时消息。
    const BATCH = 5000
    while (batch.length > 0) {
      for (const message of batch) {
        send(res, 'msg', message, message.seq)
        cursor = message.seq
      }
      if (batch.length < BATCH) break
      batch = service.messagesSince(cursor)
    }
    clients.add(res)
    req.on('close', () => clients.delete(res))
  },

  'POST /api/profile': async ({ req, res, service }) => respond(res, service.saveProfile(await readJson(req))),

  'GET /api/settings/email': async ({ res, service }) => respond(res, service.emailSettings()),

  'POST /api/settings/email': async ({ req, res, service }) => {
    log.info('[lodge] 收到邮箱设置请求')
    const body = await readJson(req)
    if (body?.action === 'test') return respond(res, await service.testEmail(body))
    if (body?.action === 'clear') {
      log.info('[lodge] 邮箱设置已断开')
      return respond(res, service.clearEmailSettings())
    }
    const saved = service.saveEmailSettings(body)
    // 只记结果，不记地址和密码；保存没到达或没通过时，日志是唯一的现场。
    if (saved?.ok === true) log.info('[lodge] 邮箱设置已保存')
    else log.warn(`[lodge] 邮箱设置没保存：${saved?.error ?? '未知原因'}`)
    return respond(res, saved)
  },

  'POST /api/rooms': async ({ req, res, service }) => respond(res, await service.createRoom(await readJson(req))),

  'POST /api/rooms/sample': async ({ req, res, service }) => {
    const body = await readJson(req)
    return respond(res, await service.createSampleRoom(body?.kind === 'chat' ? 'chat' : 'studio'))
  },

  'GET /api/rooms/:roomId/assignments': async ({ res, url, params, store }) => {
    const stage = url.searchParams.get('stage')
    const page = pageAssignments(store, params.roomId, {
      stage: stage === null || stage === '' ? null : Number(stage),
      before: url.searchParams.get('before'),
      limit: Number(url.searchParams.get('limit') ?? 50),
    })
    return json(res, 200, page)
  },

  'GET /api/workspace/memory': async ({ res, url, service }) => respond(res, await service.workspaceMemory({
    sourceRepo: url.searchParams.get('path') ?? '',
    limit: Number(url.searchParams.get('limit') ?? 20),
  })),

  'POST /api/workspace/memory/review': async ({ req, res, service }) => {
    const body = await readJson(req)
    return respond(res, await service.workspaceMemoryReview({
      sourceRepo: body.path,
      memoryId: body.memoryId,
      decision: body.decision,
    }))
  },

  'POST /api/attachments': async ({ req, res, url, service }) => {
    const mime = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
    const limit = isNativeImage(mime) ? ATTACHMENT_IMAGE_MAX_BYTES : ATTACHMENT_FILE_MAX_BYTES
    const bytes = await readRaw(req, limit)
    return respond(res, await service.uploadAttachment({
      bytes,
      mime,
      name: url.searchParams.get('name') ?? '',
    }))
  },

  'GET /api/attachments/:name': async ({ res, params, service }) => {
    const result = await service.attachmentBytes({ name: params.name })
    if (result.ok !== true) return json(res, STATUS[result.reason] ?? 500, { error: result.error })
    const { bytes, mime } = result.body
    res.writeHead(200, {
      'content-type': mime,
      'content-length': bytes.length,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    })
    return res.end(bytes)
  },

  'GET /api/rooms/:roomId/artifact': async ({ res, url, params, service }) => respond(res, await service.artifact({
    roomId: params.roomId,
    path: url.searchParams.get('path') ?? '',
  })),

  'GET /api/rooms/:roomId/memory': async ({ res, url, params, service }) => respond(res, await service.memory({
    roomId: params.roomId,
    limit: Number(url.searchParams.get('limit') ?? 20),
  })),

  'POST /api/rooms/:roomId/memory/opt-out': async ({ res, params, service }) => (
    respond(res, await service.forgetMemory({ roomId: params.roomId }))
  ),

  'POST /api/rooms/:roomId/memory/:memoryId/review': async ({ req, res, params, service }) => {
    const body = await readJson(req)
    return respond(res, await service.memoryReview({
      roomId: params.roomId,
      memoryId: params.memoryId,
      decision: body.decision,
    }))
  },

  'GET /api/rooms/:roomId/evidence/:messageId': async ({ res, params, service }) => (
    respond(res, await service.evidence(params.roomId, params.messageId))
  ),

  'GET /api/rooms/:roomId/rounds/:roundId': async ({ res, params, service }) => (
    respond(res, await service.roundDetail(params.roomId, params.roundId))
  ),

  'POST /api/rooms/:roomId/:action': async ({ req, res, params, service, store }) => {
    const result = await service.roomRequest(params.roomId, params.action, {
      method: req.method,
      readBody: () => readJson(req),
    })
    return respond(res, withPresentedRoom(store, result))
  },
}

export const HTTP_HANDLER_KEYS = Object.freeze(Object.keys(HANDLERS))

// 协议与实现的对账在加载时做一次：漏写处理函数或写下表里没有的接口，启动就失败。
const assertProtocolMatchesHandlers = () => {
  const declared = API_ROUTES.map(routeKey)
  const missing = declared.filter(key => typeof HANDLERS[key] !== 'function')
  const extra = Object.keys(HANDLERS).filter(key => !declared.includes(key))
  if (missing.length === 0 && extra.length === 0) return
  throw new Error([
    missing.length === 0 ? '' : `协议里有、实现没有：${missing.join('、')}`,
    extra.length === 0 ? '' : `实现里有、协议没有：${extra.join('、')}`,
  ].filter(Boolean).join('；'))
}
assertProtocolMatchesHandlers()

export const createHttpHandler = ({
  root,
  service,
  store,
  clients,
  send,
  chooseDirectory,
  chooseFile,
  openPath,
  actionToken = null,
}) => async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const path = url.pathname

  try {
    const blocked = requestGuard(req, path, { actionToken })
    if (blocked !== null) return json(res, 403, { error: blocked })

    for (const route of API_ROUTES) {
      if (route.method !== req.method) continue
      const params = matchRoute(route, path)
      if (params === null) continue
      // auth 目前只是协议上的声明：桌面令牌由 requestGuard 统一拦，房间动作由房间自己判。
      return await HANDLERS[routeKey(route)]({
        req, res, url, params, service, store, clients, send, chooseDirectory, chooseFile, openPath,
      })
    }

    if (path.startsWith('/api/')) return json(res, 404, { error: '没有这个接口' })
    if (req.method !== 'GET') return json(res, 405, { error: '只接受 GET' })
    return serveStatic(root, req, res, path)
  } catch (error) {
    return fail(res, error)
  }
}
