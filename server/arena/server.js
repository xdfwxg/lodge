import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBaseClient } from '../base.js'
import { createEngine } from '../engine.js'
import { workspaceRoot } from '../../platform/paths.js'
import { createArenaRunner } from './werewolf/runner.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const htmlFile = join(root, 'server', 'arena', 'public', 'index.html')

const json = (res, status, body) => {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(text)
}

const readJsonBody = req => new Promise(resolveBody => {
  let text = ''
  req.on('data', chunk => { text += chunk })
  req.on('end', () => {
    if (text.trim() === '') return resolveBody({})
    try {
      const parsed = JSON.parse(text)
      resolveBody(parsed !== null && typeof parsed === 'object' ? parsed : {})
    } catch {
      resolveBody({})
    }
  })
})

export const createArenaHandler = ({ runner, html = null } = {}) => async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const body = html ?? readFileSync(htmlFile, 'utf8')
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(body)
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/health') {
      json(res, 200, { ok: true, server: 'lodge-arena' })
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/arena/state') {
      const god = url.searchParams.get('god') === '1'
      const matchId = url.searchParams.get('match')
      json(res, 200, await runner.state({ god, matchId: matchId === null || matchId === '' ? null : matchId }))
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/arena/start') {
      const body = await readJsonBody(req)
      const engineIds = Array.isArray(body.engines) ? body.engines : null
      try {
        const started = await runner.startMatch({ engineIds })
        json(res, 202, { ok: true, active: started, state: await runner.state({}) })
      } catch (error) {
        json(res, 409, { ok: false, error: String(error?.message ?? error) })
      }
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/arena/stop') {
      const stopped = await runner.stopMatch()
      json(res, 200, { ok: true, stopped, state: await runner.state({}) })
      return
    }
    json(res, 404, { ok: false, error: '没有这个接口' })
  } catch (error) {
    json(res, 500, { ok: false, error: String(error?.message ?? error) })
  }
}

export const startArenaServer = async ({ runner, port = Number(process.env.ARENA_PORT ?? 8789), host = '127.0.0.1' } = {}) => {
  const handler = createArenaHandler({ runner })
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(port, host, resolveListen)
  })
  return server
}

const isMain = (() => {
  if (typeof process.argv[1] !== 'string' || process.argv[1] === '') return false
  try {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
})()

if (isMain) {
  const dataDir = process.env.ARENA_DATA_DIR ?? join(root, '.data', 'arena')
  const engine = createEngine({ client: createBaseClient() })
  const runner = createArenaRunner({
    engine,
    dataDir,
    workspaceRoot: workspaceRoot(),
    turnTimeoutMs: Number(process.env.WEREWOLF_TURN_TIMEOUT_MS ?? 120_000),
    log: message => console.log(`[arena] ${message}`),
  })
  const port = Number(process.env.ARENA_PORT ?? 8789)
  const server = await startArenaServer({ runner, port })
  console.log(`Lodge arena: http://127.0.0.1:${port}`)
  const shutdown = () => {
    void runner.stopMatch().finally(() => server.close(() => process.exit(0)))
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}
