// 自动注册：一台没接驱动的本机 CLI，跑一次冒烟回合就被登记成画像，之后能当房间成员用。
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBaseClient } from '../server/base.js'

const dir = dirname(fileURLToPath(import.meta.url))
const bin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', process.platform === 'win32' ? 'lodge-base-slice.exe' : 'lodge-base-slice')
const fakeAgent = join(dir, 'fake-unknown-agent.mjs')
const fakeMcpAgent = join(dir, 'fake-mcp-agent.mjs')
const fakeAcpAgent = join(dir, 'fake-acp-agent.mjs')
const fakePi = join(dir, process.platform === 'win32' ? 'fake-pi.cmd' : 'fake-pi.mjs')
const fakeSilent = join(dir, 'fake-silent-agent.mjs')
const fakeEnv = join(dir, 'fake-env-agent.mjs')
const port = 20500 + Math.floor(Math.random() * 300)
const baseUrl = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(join(tmpdir(), 'lodge-register-'))
const homeDir = join(dataDir, 'home')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const waitFor = async (check, label, tries = 200) => {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return
    await sleep(100)
  }
  throw new Error(`timeout: ${label}`)
}

const child = spawn(
  bin,
  ['--port', String(port), '--db', join(dataDir, 'base.db')],
  {
    stdio: ['ignore', 'inherit', 'inherit'],
    // 故意带一个宿主变量：注册冒烟要把它挡在外面，和真实回合同一套边界。
    env: {
      ...process.env,
      HOME: homeDir,
      LODGE_PI_BIN: fakePi,
      LODGE_SANDBOX: process.platform === 'darwin' ? 'on' : 'off',
      LODGE_SMOKE_LEAK: 'host-secret',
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

  // 1. 注册：只认 `--message` 的陌生 CLI 被认出来，画像写进用户目录。
  const card = await (await fetch(`${baseUrl}/api/instances/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'fake-agent', path: fakeAgent }),
  })).json()
  assert.equal(card?.error, undefined, `registration failed: ${card?.error}`)
  assert.equal(card.instance.driverKind, 'fake-agent')
  assert.equal(card.instance.snapshot.state, 'available')
  assert.equal(card.instance.capabilities?.tools, false, '只说正文的程序不算能动手')
  assert.equal(card.instance.capabilities?.contracts, false, '没有 gate 就不进工作室')

  const profilePath = join(homeDir, '.lodge', 'agents', 'fake-agent.json')
  assert.ok(existsSync(profilePath), '画像落在用户目录')
  const profile = JSON.parse(readFileSync(profilePath, 'utf8'))
  assert.equal(profile.dialect, 'plain-text')
  assert.deepEqual(profile.args, ['--message', '{prompt}'], '认出能用的调用形状')
  assert.equal(profile.capabilities.contracts, false)

  // 1b. 宿主的环境变量不进冒烟：这台假 CLI 看见 LODGE_SMOKE_LEAK 就不回应。
  const envCard = await (await fetch(`${baseUrl}/api/instances/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'env-agent', path: fakeEnv }),
  })).json()
  assert.equal(envCard?.error, undefined, `registration leaked host env: ${envCard?.error}`)
  assert.equal(envCard.instance.snapshot.state, 'available')
  const envProfile = JSON.parse(readFileSync(join(homeDir, '.lodge', 'agents', 'env-agent.json'), 'utf8'))
  assert.equal(envProfile.dialect, 'plain-text')

  // 2. 立刻可用：注册完的一回合走通用驱动，正文原样进房间。
  const bot = (await client.createBot({
    name: '陌生成员',
    engine: 'fake-agent',
    settings: { lease: { scope: { read: [], write: [], exec: false, network: [] } } },
  })).bot
  const group = (await client.createGroup({ name: '注册冒烟房', memberIds: [bot.id] })).group
  await client.setupGroup(group.id, {
    action: 'complete',
    cwd: dataDir,
    bulletin: 'register',
    defaultResponder: { kind: 'member', botId: bot.id },
    followMentions: false,
  })
  const before = (await client.threadMessages(group.threadId)).messages.length
  await client.sendGroupMessage(group.id, 'say lodge-ok')
  await waitFor(async () => {
    const messages = (await client.threadMessages(group.threadId)).messages.slice(before)
    return messages.some(message => message.kind === 'digest')
  }, 'registered agent turn digest')
  const messages = (await client.threadMessages(group.threadId)).messages.slice(before)
  const text = messages.find(message => message.kind === 'text')
  assert.match(String(text?.text ?? ''), /lodge-ok/)
  assert.equal(messages.find(message => message.kind === 'digest').digest.stopReason, 'completed')

  // 2b. 会说事件流、也能挂 MCP 的陌生 CLI：冒烟证明“叫得动工具”，就能进工作室。
  const mcpCard = await (await fetch(`${baseUrl}/api/instances/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'fake-mcp-agent', path: fakeMcpAgent }),
  })).json()
  assert.equal(mcpCard?.error, undefined, `mcp registration failed: ${mcpCard?.error}`)
  assert.equal(mcpCard.instance.capabilities?.tools, true, '事件流里能看到工具调用')
  assert.equal(mcpCard.instance.capabilities?.contracts, true, '挂上 MCP 并真的调用了 ping，才算交得回')
  const mcpProfile = JSON.parse(readFileSync(join(homeDir, '.lodge', 'agents', 'fake-mcp-agent.json'), 'utf8'))
  assert.equal(mcpProfile.dialect, 'claude-stream-json')
  assert.equal(mcpProfile.capabilities.contracts, true)

  // 2c. 注册出来的工作室档画像要真能跑一回合（标准参数，不是冒烟时的临时形状）。
  const mcpBot = (await client.createBot({
    name: '注册工作室成员',
    engine: 'fake-mcp-agent',
    settings: { lease: { scope: { read: [], write: [], exec: false, network: [] } } },
  })).bot
  const mcpGroup = (await client.createGroup({ name: '注册工作室房', memberIds: [mcpBot.id] })).group
  await client.setupGroup(mcpGroup.id, {
    action: 'complete',
    cwd: dataDir,
    bulletin: 'register studio',
    defaultResponder: { kind: 'member', botId: mcpBot.id },
    followMentions: false,
  })
  const mcpBefore = (await client.threadMessages(mcpGroup.threadId)).messages.length
  await client.sendGroupMessage(mcpGroup.id, 'say lodge-ok')
  await waitFor(async () => {
    const messages = (await client.threadMessages(mcpGroup.threadId)).messages.slice(mcpBefore)
    return messages.some(message => message.kind === 'digest')
  }, 'registered studio agent turn digest')
  const mcpMessages = (await client.threadMessages(mcpGroup.threadId)).messages.slice(mcpBefore)
  assert.match(String(mcpMessages.find(message => message.kind === 'text')?.text ?? ''), /lodge-ok/)
  assert.equal(mcpMessages.find(message => message.kind === 'digest').digest.stopReason, 'completed')

  // 2c0. 叫不动的程序：失败原因要带下一步，用户自己修完再来点一次。
  const silentCard = await (await fetch(`${baseUrl}/api/instances/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'fake-silent', path: fakeSilent }),
  })).json()
  assert.match(String(silentCard?.error ?? ''), /没有给出可用的回应/)
  assert.match(String(silentCard?.error ?? ''), /装好并登录后再点一次/)

  // 2d. 说 ACP 的陌生 CLI：握手成功就登记成完整的 ACP 成员（工具、MCP、权限请求都在协议里）。
  const acpCard = await (await fetch(`${baseUrl}/api/instances/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'fake-acp', path: fakeAcpAgent }),
  })).json()
  assert.equal(acpCard?.error, undefined, `acp registration failed: ${acpCard?.error}`)
  assert.equal(acpCard.instance.capabilities?.tools, true)
  assert.equal(acpCard.instance.capabilities?.contracts, true)
  assert.equal(acpCard.instance.capabilities?.approvalReview, true, 'ACP 的权限请求可以走审批卡')
  const acpProfile = JSON.parse(readFileSync(join(homeDir, '.lodge', 'agents', 'fake-acp.json'), 'utf8'))
  assert.equal(acpProfile.driver, 'acp')
  assert.deepEqual(acpProfile.args, ['--experimental-acp'])

  const acpBot = (await client.createBot({
    name: 'ACP 注册成员',
    engine: 'fake-acp',
    settings: { lease: { scope: { read: [], write: [], exec: false, network: [] } } },
  })).bot
  const acpGroup = (await client.createGroup({ name: 'ACP 注册房', memberIds: [acpBot.id] })).group
  await client.setupGroup(acpGroup.id, {
    action: 'complete',
    cwd: dataDir,
    bulletin: 'register acp',
    defaultResponder: { kind: 'member', botId: acpBot.id },
    followMentions: false,
  })
  const acpBefore = (await client.threadMessages(acpGroup.threadId)).messages.length
  await client.sendGroupMessage(acpGroup.id, 'say lodge-ok')
  await waitFor(async () => {
    const messages = (await client.threadMessages(acpGroup.threadId)).messages.slice(acpBefore)
    return messages.some(message => message.kind === 'digest')
  }, 'registered acp turn digest')
  const acpMessages = (await client.threadMessages(acpGroup.threadId)).messages.slice(acpBefore)
  assert.match(String(acpMessages.find(message => message.kind === 'text')?.text ?? ''), /lodge-ok/)
  assert.equal(acpMessages.find(message => message.kind === 'digest').digest.stopReason, 'completed')

  // 3. 同一台程序不会因为“没有专用驱动”被挡住：它已经在列表里。
  const instances = (await client.instances()).instances
  const listed = instances.find(item => item.instanceId === 'fake-agent')
  assert.ok(listed, 'registered agent is discovered')

  console.log('base-rs registration: ok')
} finally {
  child.kill('SIGTERM')
  rmSync(dataDir, { recursive: true, force: true })
}
