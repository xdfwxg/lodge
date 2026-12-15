// 内置 ACP 画像：主流 Agent 自动发现、按需探测，直接成为能进工作室的引擎。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBaseClient } from '../server/base.js'

const dir = dirname(fileURLToPath(import.meta.url))
const bin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', process.platform === 'win32' ? 'lodge-base-slice.exe' : 'lodge-base-slice')
const fakeAcp = join(dir, 'fake-acp-agent.mjs')
const fakeSilent = join(dir, 'fake-silent-agent.mjs')
const port = 20900 + Math.floor(Math.random() * 300)
const baseUrl = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(join(tmpdir(), 'lodge-base-acp-profile-'))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const waitFor = async (check, label, tries = 200) => {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return
    await sleep(100)
  }
  throw new Error(`timeout: ${label}`)
}

// 用 OpenCode 的画像接上假 ACP 程序：验证发现、探测、参数分支和真实回合走的是同一条内置路径。
const child = spawn(
  bin,
  ['--port', String(port), '--db', join(dataDir, 'base.db')],
  {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...process.env,
      HOME: join(dataDir, 'home'),
      LODGE_OPENCODE_BIN: fakeAcp,
      LODGE_VIBE_BIN: fakeSilent,
      LODGE_SANDBOX: process.platform === 'darwin' ? 'on' : 'off',
    },
  },
)

try {
  await waitFor(async () => {
    try {
      return (await fetch(`${baseUrl}/api/health`)).ok
    } catch {
      return false
    }
  }, 'health')

  const client = createBaseClient({ baseUrl })

  // 发现：列表只读事实，不执行内置画像里找到的程序。
  const listed = (await client.instances()).instances
  const opencode = listed.find(item => item.instanceId === 'opencode')
  assert.ok(opencode, 'built-in ACP profile is discovered')
  assert.equal(opencode.displayName, 'OpenCode')
  assert.equal(opencode.snapshot.state, 'unknown', 'listing does not run the agent')
  assert.deepEqual(opencode.capabilities, {}, 'capabilities wait for a probe')

  // 探测：ACP 引擎自带工具、MCP、权限请求和判定收口能力，不需要再跑注册冒烟。
  const probed = (await client.probeInstances(['opencode'])).instances.find(item => item.instanceId === 'opencode')
  assert.equal(probed.snapshot.state, 'available')
  assert.equal(probed.binary, fakeAcp)
  assert.equal(probed.capabilities.tools, true)
  assert.equal(probed.capabilities.contracts, true)
  assert.equal(probed.capabilities.approvalReview, true)
  assert.equal(probed.capabilities.mcpApproval, true)
  assert.equal(probed.capabilities.scope, 'coarse')

  // 命令在但不说 ACP：握手不通就不能冒充可用，理由要说清。
  const silent = (await client.probeInstances(['vibe'])).instances.find(item => item.instanceId === 'vibe')
  assert.equal(silent.snapshot.state, 'unavailable')
  assert.match(silent.snapshot.reason, /ACP 握手/)
  assert.deepEqual(silent.capabilities, {})

  // 真实回合：内置画像按 `acp` 子命令拉起，ACP 握手、正文和收尾都通。
  const bot = (await client.createBot({
    name: 'OpenCode 成员',
    engine: 'opencode',
    settings: { lease: { scope: { read: [], write: [], exec: false, network: [] } } },
  })).bot
  const group = (await client.createGroup({ name: '内置 ACP 房', memberIds: [bot.id] })).group
  await client.setupGroup(group.id, {
    action: 'complete',
    cwd: dataDir,
    bulletin: 'acp profile',
    defaultResponder: { kind: 'member', botId: bot.id },
    followMentions: false,
  })
  await client.sendGroupMessage(group.id, 'say lodge-ok')
  await waitFor(async () => {
    const messages = (await client.threadMessages(group.threadId)).messages
    return messages.some(message => message.kind === 'digest')
  }, 'built-in acp turn digest')
  const messages = (await client.threadMessages(group.threadId)).messages
  assert.match(String(messages.find(message => message.kind === 'text')?.text ?? ''), /lodge-ok/)
  assert.equal(messages.find(message => message.kind === 'digest').digest.stopReason, 'completed')

  console.log('base-rs acp profiles: ok')
} finally {
  child.kill('SIGTERM')
  rmSync(dataDir, { recursive: true, force: true })
}
