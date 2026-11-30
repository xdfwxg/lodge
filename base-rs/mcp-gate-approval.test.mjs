// 基座网关的审批闸门：转发外部工具前先问基座端点；拒绝、问不通、超时都不转发。
// 不连模型：一个会记账的假上游 + 一个假审批端点。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))
const bin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', process.platform === 'win32' ? 'lodge-base-slice.exe' : 'lodge-base-slice')
const fixture = join(dir, 'fixtures', 'mcp-log.mjs')
const work = mkdtempSync(join(tmpdir(), 'lodge-gate-approval-'))
const log = join(work, 'calls.log')

// 假审批端点：mode 决定这一轮怎么答。
let mode = 'allow'
const received = []
const server = createServer((request, response) => {
  let body = ''
  request.on('data', chunk => { body += chunk })
  request.on('end', () => {
    received.push(JSON.parse(body))
    if (mode === 'hang') return
    if (mode === 'not-found') {
      response.statusCode = 404
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ error: '没有这个回合' }))
      return
    }
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ behavior: mode === 'deny' ? 'deny' : 'allow' }))
  })
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const approvalUrl = `http://127.0.0.1:${server.address().port}/api/approvals`

const start = (env) => {
  const child = spawn(bin, ['--mcp-gate'], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const pending = new Map()
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    buffer += chunk
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line !== '') {
        const message = JSON.parse(line)
        const waiter = pending.get(String(message.id))
        if (waiter !== undefined) {
          pending.delete(String(message.id))
          waiter(message)
        }
      }
      index = buffer.indexOf('\n')
    }
  })
  let nextId = 1
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++
    const timer = setTimeout(() => {
      pending.delete(String(id))
      reject(new Error(`timeout: ${method}`))
    }, 10_000)
    pending.set(String(id), message => {
      clearTimeout(timer)
      resolve(message)
    })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  return { child, request }
}

const approvalEnv = () => ({
  LODGE_MCP_UPSTREAM: JSON.stringify({ command: process.execPath, args: [fixture], env: { LODGE_TEST_MCP_LOG: log } }),
  LODGE_MCP_NAME: 'probe',
  LODGE_APPROVAL_URL: approvalUrl,
  LODGE_APPROVAL_THREAD: 'thread-1',
  LODGE_APPROVAL_BOT: 'bot-1',
  LODGE_APPROVAL_TURN: 'turn-1',
  // 端点超时用：网关自己等不了十一分钟。
  LODGE_APPROVAL_TIMEOUT_MS: '600',
})

const initialize = async request => {
  await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'test', version: '0' },
  })
}

const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [])

let gated = null
let ungated = null
try {
  // 有审批：先初始化，再逐种结论调用。
  gated = start(approvalEnv())
  await initialize(gated.request)
  gated.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)

  // 1) 放行：上游真的被调用，结果原样回来。
  mode = 'allow'
  const allowed = await gated.request('tools/call', { name: 'ping', arguments: { command: 'git push origin main' } })
  assert.equal(allowed.result.content[0].text, 'pong', '放行之后上游的结果原样回来')
  assert.deepEqual(calls(), ['ping'], '放行之后上游被调用一次')
  assert.equal(received.length, 1, '每条外部工具调用问一次')
  const card = received[0]
  assert.equal(card.threadId, 'thread-1')
  assert.equal(card.botId, 'bot-1')
  assert.equal(card.turnId, 'turn-1')
  assert.equal(card.tool, 'mcp__probe__ping', '卡上写服务器与工具名')
  assert.equal(card.detail, 'git push origin main', '卡上带参数摘要')

  // 2) 人拒绝：不转发，回一条可读的工具错误。
  mode = 'deny'
  const denied = await gated.request('tools/call', { name: 'ping', arguments: {} })
  assert.equal(denied.result.isError, true)
  assert.match(denied.result.content[0].text, /这一步没有放行：mcp__probe__ping/)
  assert.deepEqual(calls(), ['ping'], '拒绝之后上游没有被调用')

  // 3) 端点说不认识这个回合（404）：同样不放行。
  mode = 'not-found'
  const missing = await gated.request('tools/call', { name: 'ping', arguments: {} })
  assert.equal(missing.result.isError, true)
  assert.match(missing.result.content[0].text, /审批没有接通/)
  assert.deepEqual(calls(), ['ping'], '问不通就不转发')

  // 4) 端点一直不回：网关按自己的上限收口，拒绝。
  mode = 'hang'
  const started = Date.now()
  const timedOut = await gated.request('tools/call', { name: 'ping', arguments: {} })
  assert.equal(timedOut.result.isError, true)
  assert.match(timedOut.result.content[0].text, /审批没有接通/)
  assert.ok(Date.now() - started < 5_000, '超时按自己的上限收口，不干等')
  assert.deepEqual(calls(), ['ping'], '超时也不转发')

  // 5) 没配审批入口：照旧转发，不假装问过人。
  mode = 'allow'
  ungated = start({
    LODGE_MCP_UPSTREAM: JSON.stringify({ command: process.execPath, args: [fixture], env: { LODGE_TEST_MCP_LOG: log } }),
    LODGE_MCP_NAME: 'probe',
  })
  await initialize(ungated.request)
  const open = await ungated.request('tools/call', { name: 'ping', arguments: {} })
  assert.equal(open.result.content[0].text, 'pong')
  assert.deepEqual(calls(), ['ping', 'ping'], '没配审批就不多问')
  assert.equal(received.length, 4, '没有新增审批请求')

  console.log('mcp gate approval: 放行才转发，拒绝/问不通/超时都不转发')
} finally {
  gated?.child.kill('SIGKILL')
  ungated?.child.kill('SIGKILL')
  server.closeAllConnections?.()
  server.close()
  rmSync(work, { recursive: true, force: true })
}
