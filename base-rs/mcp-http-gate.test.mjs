// URL 型 MCP 服务器：前面加一层传输桥，再交给基座网关——裁剪、落盘、封顶和 stdio 一样。
// 桥本身要证明三件事：会话头被复用、声明过的请求头送到、SSE 和普通 JSON 都能读。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))
const bin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', process.platform === 'win32' ? 'lodge-base-slice.exe' : 'lodge-base-slice')
const fixture = join(dir, 'fixtures', 'mcp-http-big.mjs')
const bridge = join(dir, 'src', 'mcp_http_bridge.mjs')
const spill = mkdtempSync(join(tmpdir(), 'lodge-http-gate-spill-'))

const server = spawn(process.execPath, [fixture], { stdio: ['ignore', 'pipe', 'inherit'] })
const port = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('HTTP MCP fixture did not start')), 10_000)
  let buffer = ''
  server.stdout.setEncoding('utf8')
  server.stdout.on('data', chunk => {
    buffer += chunk
    const match = /LISTENING (\d+)/.exec(buffer)
    if (match !== null) {
      clearTimeout(timer)
      resolve(Number(match[1]))
    }
  })
})

const upstream = JSON.stringify({
  command: process.execPath,
  args: [bridge],
  env: {
    LODGE_MCP_URL: `http://127.0.0.1:${port}/mcp`,
    LODGE_MCP_HEADERS: JSON.stringify({ 'x-lodge-test': 'yes' }),
  },
})
const child = spawn(bin, ['--mcp-gate'], {
  env: {
    ...process.env,
    LODGE_MCP_UPSTREAM: upstream,
    LODGE_MCP_NAME: 'remote',
    LODGE_MCP_SPILL_DIR: spill,
    LODGE_MCP_BUDGET: '1000',
    LODGE_MCP_TOOL_CAP: '2',
  },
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
  }, 15_000)
  pending.set(String(id), message => {
    clearTimeout(timer)
    resolve(message)
  })
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
})

try {
  const init = await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'test', version: '0' },
  })
  // 桥要先拿到会话头，后面的请求才能被远端接受——这一步过了就说明复用成立。
  assert.equal(init.result.serverInfo.name, 'big-http')
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)

  const list = await request('tools/list', {})
  assert.equal(list.result.tools.length, 3, '远端三个工具封顶两个，另加一个读回工具')
  assert.equal(list.result.tools.at(-1).name, 'lodge_mcp_read')

  const small = await request('tools/call', { name: 'small', arguments: {} })
  assert.equal(small.result.content[0].text, 'ok', '普通 JSON 回答原样放行')

  const big = await request('tools/call', { name: 'big', arguments: {} })
  const text = big.result.content[0].text
  assert.ok(text.length < 20_000, '远端的长结果也要裁')
  assert.ok(text.startsWith('x'.repeat(1_000)), '保留开头')
  assert.match(text, /完整结果在/)
  const files = readdirSync(spill).filter(name => name.endsWith('.txt'))
  assert.equal(files.length, 1, '全文只落一份')
  assert.equal(readFileSync(join(spill, files[0]), 'utf8').length, 20_000)

  const page = await request('tools/call', {
    name: 'lodge_mcp_read',
    arguments: { path: join(spill, files[0]), offset: 5, limit: 8 },
  })
  assert.equal(page.result.isError, false)
  assert.equal(page.result.content[0].text.slice(0, 8), 'x'.repeat(8))

  child.stdin.end()
  const code = await new Promise(resolve => child.on('exit', resolve))
  assert.equal(code, 0, '桥退出后网关也干净退出')

  // 远端拒绝时也要有一句理由：请求不能一直挂着等。
  const rejected = spawn(process.execPath, [bridge], {
    env: {
      ...process.env,
      LODGE_MCP_URL: `http://127.0.0.1:${port}/mcp`,
      LODGE_MCP_HEADERS: JSON.stringify({ 'x-lodge-test': 'no' }),
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  try {
    const answer = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('bridge did not answer a rejected request')), 10_000)
      let text = ''
      rejected.stdout.setEncoding('utf8')
      rejected.stdout.on('data', chunk => {
        text += chunk
        const line = text.split('\n').find(item => item.trim() !== '')
        if (line !== undefined) {
          clearTimeout(timer)
          resolve(JSON.parse(line))
        }
      })
      rejected.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'initialize', params: { protocolVersion: '2024-11-05' } })}\n`)
    })
    assert.equal(answer.id, 9)
    assert.match(answer.error.message, /400/, '远端拒绝时带回状态码')
  } finally {
    rejected.kill('SIGKILL')
  }
} finally {
  child.kill('SIGKILL')
  server.kill('SIGKILL')
  rmSync(spill, { recursive: true, force: true })
}
