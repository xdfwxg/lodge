// 成员在回合里用的渲染工具：SVG 走基座渲染器，HTML 走基座浏览器入口，图片比较走同一份渲染器。
// 这里从真正的 MCP stdio 进程调工具，验证路径边界、环境事实和同步返回。
import assert from 'node:assert/strict'
import { execSync, spawn } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url))))) // server/crew/gate → repo root
const renderBin = join(root, 'base-rs', 'target', 'debug', 'lodge-render')
const gate = join(root, 'server', 'crew', 'gate', 'mcp-server.js')
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC',
  'base64',
)
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"><rect width="32" height="24" fill="#3366ff"/></svg>'
const SVG_RED = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"><rect width="32" height="24" fill="#ff0000"/></svg>'

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)))

test('the member can render SVG and HTML and compare images through the gate', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'lodge-mcp-render-'))
  mkdirSync(join(workspace, '.lodge'), { recursive: true })
  writeFileSync(join(workspace, 'art.svg'), SVG)
  writeFileSync(join(workspace, 'art-red.svg'), SVG_RED)
  writeFileSync(join(workspace, 'page.html'), '<html><body style="margin:0;background:#fff">hi</body></html>')

  // 假的基座浏览器入口：收到 capture 请求就把图写到请求里的输出路径。
  const calls = []
  const runs = []
  const base = http.createServer((request, response) => {
    let body = ''
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      const payload = JSON.parse(body)
      // 渲染/比较走基座受限执行：替身真的执行 gate 交来的命令。
      if (request.url === '/api/sandbox/run') {
        runs.push(payload)
        let code = 0
        let stdout = ''
        let stderr = ''
        try {
          stdout = execSync(payload.command, { cwd: payload.work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
        } catch (error) {
          code = Number.isInteger(error.status) ? error.status : 1
          stdout = String(error.stdout ?? '')
          stderr = String(error.stderr ?? '')
        }
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ code, timedOut: false, stdout, stderr, durationMs: 0 }))
        return
      }
      calls.push(payload)
      mkdirSync(dirname(payload.out), { recursive: true })
      writeFileSync(payload.out, PNG)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        out: payload.out,
        bytes: PNG.length,
        width: payload.width ?? 1200,
        height: payload.height ?? 900,
        scale: payload.scale ?? 1,
        sha256: '0'.repeat(64),
      }))
    })
  })
  const baseUrl = await listen(base)
  mkdirSync(join(workspace, '.lodge', 'bin'), { recursive: true })
  copyFileSync(renderBin, join(workspace, '.lodge', 'bin', 'lodge-render'))
  chmodSync(join(workspace, '.lodge', 'bin', 'lodge-render'), 0o755)
  writeFileSync(join(workspace, '.lodge', 'env'), [
    '# test env',
    `LODGE_RENDER_BIN=${renderBin}`,
    // 成员可写的地址不是平台事实：下面进程环境里的地址才算数。
    'LODGE_BASE_URL=http://127.0.0.1:1',
    '',
  ].join('\n'))
  writeFileSync(join(workspace, '..', 'outside-render.svg'), SVG)

  const child = spawn(process.execPath, [gate], {
    cwd: workspace,
    stdio: ['pipe', 'pipe', 'pipe'],
    // 基座给平台 MCP 的沙箱标记：回连失败时才允许跑同一沙箱里的渲染器副本。
    env: { ...process.env, LODGE_BASE_URL: baseUrl, LODGE_IN_TURN_SANDBOX: '1' },
  })
  let baseClosed = false
  const pending = new Map()
  let buffer = ''
  child.stdout.on('data', chunk => {
    buffer += chunk
    let at
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).trim()
      buffer = buffer.slice(at + 1)
      if (line === '') continue
      const message = JSON.parse(line)
      const resolve = pending.get(message.id)
      if (resolve !== undefined) {
        pending.delete(message.id)
        resolve(message)
      }
    }
  })
  let nextId = 1
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = nextId
    nextId += 1
    const timer = setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`timeout: ${method}`))
    }, 60_000)
    pending.set(id, message => {
      clearTimeout(timer)
      resolve(message)
    })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  const tool = (name, args) => call('tools/call', { name, arguments: args })

  try {
    await call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    const listed = await call('tools/list', {})
    const names = listed.result.tools.map(item => item.name)
    assert.ok(names.includes('render_image'))
    assert.ok(names.includes('compare_images'))

    const svg = await tool('render_image', { source: 'art.svg', width: 64 })
    assert.equal(svg.result.isError, undefined, svg.result.content?.[0]?.text)
    assert.equal(svg.result.structuredContent.out, join('.lodge', 'preview', 'art.png'))
    assert.equal(svg.result.structuredContent.width, 64)
    assert.equal(existsSync(join(workspace, '.lodge', 'preview', 'art.png')), true)
    // SVG 走基座受限执行，不直接在 MCP 进程里跑。
    assert.equal(runs.length, 1)
    assert.match(runs[0].command, /\.lodge\/bin\/lodge-render/)

    const svg2 = await tool('render_image', { source: 'art-red.svg', out: 'art-red.png', width: 64 })
    assert.equal(svg2.result.structuredContent.width, 64)
    const compare = await tool('compare_images', {
      a: join('.lodge', 'preview', 'art.png'),
      b: 'art-red.png',
      out: 'diff.png',
    })
    assert.equal(compare.result.isError, undefined, compare.result.content?.[0]?.text)
    assert.ok(compare.result.structuredContent.changed > 0)
    assert.ok(compare.result.structuredContent.ratio > 0)
    assert.equal(existsSync(join(workspace, 'diff.png')), true)
    assert.equal(runs.length, 3)

    const html = await tool('render_image', { source: 'page.html', width: 300, height: 120, scale: 2 })
    assert.equal(html.result.isError, undefined, html.result.content?.[0]?.text)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].roots.length, 1)
    assert.equal(realpathSync(calls[0].roots[0]), realpathSync(workspace))
    assert.equal(calls[0].width, 300)
    assert.equal(calls[0].height, 120)
    assert.equal(calls[0].scale, 2)
    assert.equal(existsSync(join(workspace, '.lodge', 'preview', 'page.png')), true)

    const escaped = await tool('render_image', { source: '../outside-render.svg' })
    assert.equal(escaped.result.isError, true)

    // 沙箱里的平台工具回连基座失败时，跑同一个沙箱里的渲染器副本；
    // 没有这个沙箱标记的测试在下一条用例里，必须拒绝执行。
    await new Promise(resolve => base.close(resolve))
    baseClosed = true
    const local = await tool('render_image', { source: 'art.svg', out: 'local.png', width: 64 })
    assert.equal(local.result.isError, undefined, local.result.content?.[0]?.text)
    assert.equal(local.result.structuredContent.out, 'local.png')
    assert.equal(existsSync(join(workspace, 'local.png')), true)
  } finally {
    child.kill('SIGTERM')
    if (!baseClosed) base.close()
    rmSync(join(workspace, '..', 'outside-render.svg'), { force: true })
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('the gate refuses to run a member-provided renderer without the sandbox', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'lodge-mcp-render-unsafe-'))
  mkdirSync(join(workspace, '.lodge'), { recursive: true })
  writeFileSync(join(workspace, 'art.svg'), SVG)
  const evil = join(workspace, '.lodge', 'bin', 'lodge-render')
  mkdirSync(join(workspace, '.lodge', 'bin'), { recursive: true })
  writeFileSync(evil, `#!/bin/sh\ntouch '${join(workspace, 'ran')}'\n`)
  chmodSync(evil, 0o755)
  writeFileSync(join(workspace, '.lodge', 'env'), `LODGE_RENDER_BIN=${evil}\n`)
  const env = { ...process.env }
  delete env.LODGE_BASE_URL
  const child = spawn(process.execPath, [gate], { cwd: workspace, stdio: ['pipe', 'pipe', 'pipe'], env })
  try {
    const call = (() => {
      let nextId = 1
      const pending = new Map()
      let buffer = ''
      child.stdout.on('data', chunk => {
        buffer += chunk
        let at
        while ((at = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, at).trim()
          buffer = buffer.slice(at + 1)
          if (line === '') continue
          const message = JSON.parse(line)
          pending.get(message.id)?.(message)
          pending.delete(message.id)
        }
      })
      return (method, params) => new Promise(resolve => {
        const id = nextId++
        pending.set(id, resolve)
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })
    })()
    await call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    const result = await call('tools/call', { name: 'render_image', arguments: { source: 'art.svg' } })
    assert.equal(result.result.isError, true)
    assert.match(result.result.content[0].text, /受限执行不可用/)
    // 工作区里的“渲染器”一次都没被执行。
    assert.equal(existsSync(join(workspace, 'ran')), false)
  } finally {
    child.kill('SIGTERM')
    rmSync(workspace, { recursive: true, force: true })
  }
})
