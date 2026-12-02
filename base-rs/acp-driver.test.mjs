// ACP 驱动契约：握手、开会话、正文、工具调用进回执、权限请求可自动放行。
// 用 fake-acp-agent.mjs 说同一套 JSON-RPC（不调模型）。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBaseClient } from '../server/base.js'

const dir = dirname(fileURLToPath(import.meta.url))
const bin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', process.platform === 'win32' ? 'lodge-base-slice.exe' : 'lodge-base-slice')
const fakeAcp = join(dir, 'fake-acp-agent.mjs')
// 自检要求 pi 可执行文件接受扩展入口；ACP 契约本身不跑 pi，用同一个替身满足探针。
const fakePi = join(dir, process.platform === 'win32' ? 'fake-pi.cmd' : 'fake-pi.mjs')
chmodSync(fakeAcp, 0o755)
const dataDir = mkdtempSync(join(tmpdir(), 'lodge-acp-'))
const homeDir = join(dataDir, 'home')
mkdirSync(join(homeDir, '.lodge', 'agents'), { recursive: true })
writeFileSync(join(homeDir, '.lodge', 'agents', 'fake-acp.json'), JSON.stringify({
  id: 'fake-acp',
  display: 'Fake ACP',
  driver: 'acp',
  binary: { path: fakeAcp, names: ['fake-acp-agent.mjs'] },
  helpArgs: ['--help'],
  requiredFlags: [],
  models: { source: 'cli' },
  capabilities: { approvalReview: true, streaming: true, tools: true, contracts: true, scope: 'coarse' },
  args: [],
}))

const port = 21000 + Math.floor(Math.random() * 300)
const baseUrl = `http://127.0.0.1:${port}`
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const waitFor = async (check, label, tries = 300) => {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return
    await sleep(100)
  }
  throw new Error(`timeout: ${label}`)
}

const child = spawn(
  bin,
  ['--port', String(port), '--db', join(dataDir, 'base.db')],
  { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, HOME: homeDir, LODGE_PI_BIN: fakePi, LODGE_SANDBOX: process.platform === 'darwin' ? 'on' : 'off' } },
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

  // 1. 发现与探针：画像驱动的 ACP agent 出现在同一张表里。
  const instance = (await client.probeInstances(['fake-acp'])).instances.find(item => item.instanceId === 'fake-acp')
  assert.ok(instance, 'ACP agent is discovered')
  assert.equal(instance.snapshot.state, 'available')
  assert.equal(instance.capabilities?.tools, true)
  assert.equal(instance.capabilities?.contracts, true)

  const bot = async (settings = {}) => (await client.createBot({
    name: 'ACP 成员',
    engine: 'fake-acp',
    settings: { lease: { scope: { read: [], write: [], exec: false, network: [] } }, ...settings },
  })).bot
  const plain = await bot()
  const group = (await client.createGroup({ name: 'ACP 契约房', memberIds: [plain.id] })).group
  await client.setupGroup(group.id, {
    action: 'complete',
    cwd: dataDir,
    bulletin: 'acp',
    defaultResponder: { kind: 'member', botId: plain.id },
    followMentions: false,
  })
  const messages = async () => (await client.threadMessages(group.threadId)).messages

  // 2. 普通回合：正文累加、工具调用进活动与回执。
  let from = (await messages()).length
  await client.sendGroupMessage(group.id, 'say lodge-ok')
  await waitFor(async () => (await messages()).slice(from).some(message => message.kind === 'digest'), 'turn digest')
  const messagesAfter = (await messages()).slice(from)
  assert.match(String(messagesAfter.find(message => message.kind === 'text')?.text ?? ''), /lodge-ok/)
  const digest = messagesAfter.find(message => message.kind === 'digest').digest
  assert.equal(digest.stopReason, 'completed')
  assert.deepEqual(digest.receipt.submissions, [{ tool: 'files__ping', submissionId: 'sub-acp-1' }])
  assert.ok(messagesAfter.some(message => message.kind === 'activity' && message.tool?.name === 'files__ping'))

  // 3. 权限请求：租约是 auto 时直接放行，回合照常结束。
  const autoBot = await bot({ lease: { scope: { read: [], write: [], exec: false, network: [] }, approval: 'auto' } })
  const autoGroup = (await client.createGroup({ name: 'ACP 自动审批房', memberIds: [autoBot.id] })).group
  await client.setupGroup(autoGroup.id, {
    action: 'complete',
    cwd: dataDir,
    bulletin: 'acp auto',
    defaultResponder: { kind: 'member', botId: autoBot.id },
    followMentions: false,
  })
  const autoMessages = async () => (await client.threadMessages(autoGroup.threadId)).messages
  from = (await autoMessages()).length
  await client.sendGroupMessage(autoGroup.id, '审批一下再回 lodge-ok')
  await waitFor(async () => (await autoMessages()).slice(from).some(message => message.kind === 'digest'), 'permission turn digest')
  const autoDigest = (await autoMessages()).slice(from).find(message => message.kind === 'digest').digest
  assert.equal(autoDigest.stopReason, 'completed', 'auto 租约下权限请求不等人')
  assert.equal(autoDigest.receipt.submissions[0]?.submissionId, 'sub-acp-1')

  // 4. 空闲预算：一直不出字就停，不等墙上时间（这里是一分钟）。
  const idleBot = await bot({ lease: { scope: { read: [], write: [], exec: false, network: [] }, budget: { idleMs: 1200, maxMs: 60_000 } } })
  const idleGroup = (await client.createGroup({ name: 'ACP 静默房', memberIds: [idleBot.id] })).group
  await client.setupGroup(idleGroup.id, {
    action: 'complete',
    cwd: dataDir,
    bulletin: 'acp idle',
    defaultResponder: { kind: 'member', botId: idleBot.id },
    followMentions: false,
  })
  const idleMessages = async () => (await client.threadMessages(idleGroup.threadId)).messages
  from = (await idleMessages()).length
  await client.sendGroupMessage(idleGroup.id, '慢')
  await waitFor(async () => (await idleMessages()).slice(from).some(message => message.kind === 'stopped'
    && String(message.text).includes('没有动静')), 'idle budget stops a silent acp turn')
  const idleDigest = (await idleMessages()).slice(from).find(message => message.kind === 'digest')?.digest
  assert.equal(idleDigest?.stopReason, 'stopped')

  console.log('base-rs acp driver: ok')
} finally {
  child.kill('SIGTERM')
  rmSync(dataDir, { recursive: true, force: true })
}
