// SSE 回放夹具：把一次真实的事件流拍下来，之后在本地按同一节奏重放，用来复现
// “加载时成串推送 → React update depth”这类偶发问题。
//
// 捕获：node scripts/sse-fixture.mjs capture [baseUrl] [out]
// 重放：e2e/sse-replay.spec.mjs（有夹具才跑，没有就 skip 并说明怎么拍）。
import { createServer } from 'node:http'
import { readFileSync, writeFileSync, existsSync, statSync, createReadStream } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { DEFAULT_LODGE_URL } from '../shared/ports.js'

const DEFAULT_OUT = process.env.LODGE_SSE_FIXTURE ?? '.data/fixtures/sse.json'

export const capture = async ({ baseUrl = DEFAULT_LODGE_URL, out = DEFAULT_OUT, maxFrames = 600, idleMs = 1500 } = {}) => {
  const state = await (await fetch(`${baseUrl}/api/state`)).json()
  const frames = []
  const controller = new AbortController()
  const response = await fetch(`${baseUrl}/api/events?since=0`, { signal: controller.signal })
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let lastAt = Date.now()
  try {
    while (frames.length < maxFrames && Date.now() - lastAt <= idleMs) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise(resolveChunk => setTimeout(() => resolveChunk({ timeout: true }), idleMs)),
      ])
      if (chunk?.timeout === true || chunk?.done === true) break
      buffer += decoder.decode(chunk.value, { stream: true })
      let cut = buffer.indexOf('\n\n')
      while (cut >= 0) {
        const block = buffer.slice(0, cut)
        buffer = buffer.slice(cut + 2)
        const event = /^event: (.+)$/m.exec(block)?.[1]
        const data = /^data: (.+)$/m.exec(block)?.[1]
        if (event !== undefined && data !== undefined) {
          frames.push({ event, data })
          lastAt = Date.now()
        }
        cut = buffer.indexOf('\n\n')
      }
    }
  } finally {
    controller.abort()
  }
  writeFileSync(out, JSON.stringify({ capturedAt: new Date().toISOString(), state, frames }, null, 2))
  return { out, frames: frames.length, rooms: (state.rooms ?? []).length }
}

const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.json': 'application/json' }

/// 重放：先给状态，再把整段事件一口气写出去（模拟浏览器把重放放在一个任务里派发）。
export const serve = ({ fixture = DEFAULT_OUT, root = 'ui/dist', port = 8792 } = {}) => new Promise(resolveServer => {
  const data = JSON.parse(readFileSync(fixture, 'utf8'))
  const dist = resolve(root)
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(data.state))
      return
    }
    if (url.pathname === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, runtime: { ok: true }, engines: [] }))
      return
    }
    if (url.pathname === '/api/ping') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ server: 'lodge' }))
      return
    }
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
      const burst = data.frames.map(frame => `event: ${frame.event}\ndata: ${frame.data}\n\n`).join('')
      res.write(burst)
      return
    }
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname)
    if (!existsSync(path) || !statSync(path).isFile()) {
      res.writeHead(404)
      res.end('not found')
      return
    }
    res.writeHead(200, { 'content-type': MIME[extname(path)] ?? 'application/octet-stream' })
    createReadStream(path).pipe(res)
  })
  server.listen(port, '127.0.0.1', () => resolveServer({ server, url: `http://127.0.0.1:${port}`, frames: data.frames.length }))
})

if (process.argv[1]?.endsWith('sse-fixture.mjs')) {
  const [command, baseArg, outArg] = process.argv.slice(2)
  if (command === 'capture') {
    const result = await capture({ baseUrl: baseArg ?? undefined, out: outArg ?? DEFAULT_OUT })
    console.log(`sse fixture: ${result.frames} 帧 / ${result.rooms} 间房 → ${result.out}`)
  } else {
    console.log('用法：node scripts/sse-fixture.mjs capture [baseUrl] [out]')
  }
}
