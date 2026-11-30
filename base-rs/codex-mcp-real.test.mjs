// 真实 codex 的 MCP 冒烟（会调用模型，按需运行）：挂一个只有 ping 的 MCP 服务器，
// 要求模型调用它。锁住一条回归：exec 模式的审批策略是 never，只有 --approve-for-me 能让
// MCP 工具真的跑起来；少了这一步，codex 成员能跑 shell 却永远交不回结果。
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBaseClient } from '../server/base.js'

const dir = dirname(fileURLToPath(import.meta.url))
const bin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', process.platform === 'win32' ? 'lodge-base-slice.exe' : 'lodge-base-slice')
const keyFile = process.env.LODGE_CODEX_KEY_FILE ?? join(homedir(), '.codex', 'deepseek.key')
const probe = join(dir, 'src', 'probe-mcp.mjs')
const port = 22100 + Math.floor(Math.random() * 300)
const baseUrl = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(join(tmpdir(), 'lodge-base-codex-mcp-'))
const workDir = mkdtempSync(join(tmpdir(), 'lodge-codex-mcp-work-'))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const has = command => {
  try {
    execFileSync('which', [command], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
const hasKey = () => {
  try {
    return readFileSync(keyFile, 'utf8').trim() !== ''
  } catch {
    return false
  }
}
if (!has('codex')) {
  console.log('base-rs real codex mcp: skip（本机没有 codex 命令）')
  process.exit(0)
}
if (!hasKey()) {
  console.log(`base-rs real codex mcp: skip（没有 ${keyFile}）`)
  process.exit(0)
}
if (!existsSync(probe)) {
  console.log('base-rs real codex mcp: skip（没有 probe-mcp.mjs）')
  process.exit(0)
}

const child = spawn(bin, ['--port', String(port), '--db', join(dataDir, 'base.db')], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, LODGE_SANDBOX: 'on' } })
// 跳过时也要把基座和临时目录收掉：process.exit 不会走 finally。
const skip = message => {
  child.kill('SIGTERM')
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(workDir, { recursive: true, force: true })
  console.log(message)
  process.exit(0)
}
try {
  let ready = false
  for (let i = 0; i < 200 && !ready; i += 1) {
    try { ready = (await fetch(`${baseUrl}/api/health`)).ok } catch {}
    if (!ready) await sleep(100)
  }
  if (!ready) throw new Error('基座没有起来')
  const client = createBaseClient({ baseUrl })
  await client.probeInstances(['codex']).catch(() => {})
  const codex = (await client.instances()).instances.find(instance => instance.instanceId === 'codex')
  if (!codex || codex.snapshot?.state !== 'available') {
    skip(`base-rs real codex mcp: skip（codex 不可用：${codex?.snapshot?.reason ?? '没有发现'}）`)
  }
  // 严格档只放行声明的读根：探针脚本在仓里，要显式声明，服务才起得来（真机：手握手超时）。
  await client.createMcpServer({ name: 'lodge_probe', command: process.execPath, args: [probe], readRoots: [dir], enabled: true })
  const bot = (await client.createBot({
    name: '真实 codex MCP',
    modelSelection: { instanceId: 'codex', model: codex.models?.default ?? 'deepseek-chat' },
    settings: { lease: { scope: { read: [], write: [], exec: true, network: [] }, mcp: { servers: ['lodge_probe'] } } },
  })).bot
  const group = (await client.createGroup({ name: '真实 codex MCP 房', memberIds: [bot.id] })).group
  await client.setupGroup(group.id, {
    action: 'complete',
    cwd: workDir,
    bulletin: 'codex mcp',
    defaultResponder: { kind: 'member', botId: bot.id },
    followMentions: false,
  })
  const before = (await client.threadMessages(group.threadId)).messages.length
  await client.sendGroupMessage(group.id, 'Call the MCP tool `ping` from server `lodge_probe`, then reply with exactly: MCP-OK')
  let terminal = null
  let card = null
  for (let i = 0; i < 6000; i += 1) {
    const messages = (await client.threadMessages(group.threadId)).messages.slice(before)
    // codex 没有原生审批通道：外部 MCP 工具由网关先问，测试替人回答一次。
    const pending = messages.find(message => (
      message.kind === 'question' && message.card?.requestType === 'permission'
    ))
    if (pending !== undefined && card === null) {
      card = pending
      assert.match(String(pending.card?.tool ?? ''), /lodge_probe|ping/, '审批卡要带服务器与工具名')
      await client.respondToCard(group.threadId, pending.card.requestId, 'allow')
    }
    const digest = messages.find(message => message.kind === 'digest')
    if (digest) { terminal = { digest, messages }; break }
    await sleep(100)
  }
  if (terminal && card === null) {
    const activities = terminal.messages.filter(message => message.kind === 'activity').map(message => message.tool ?? {})
    console.error('debug activities:', JSON.stringify(activities, null, 2))
    console.error('debug reply:', JSON.stringify(terminal.digest.digest.reply ?? ''))
  }
  assert.ok(card, 'codex 的外部 MCP 工具要先开审批卡')
  assert.ok(terminal, 'codex 在 180 秒内没有给出终态')
  if (terminal.digest.digest.stopReason !== 'completed') {
    throw new Error(`codex 回合没有正常结束：${String(terminal.digest.digest.reply ?? '').slice(0, 300)}`)
  }
  const tools = terminal.messages.filter(message => message.kind === 'activity').map(message => message.tool?.name ?? '')
  assert.ok(tools.some(name => /ping/i.test(name)), `MCP 工具要被真的调用；实际调用：${tools.join('、') || '没有'}`)
  console.log(`real codex mcp: ping 调用成功（${tools.join('、')}）`)
} finally {
  child.kill('SIGTERM')
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(workDir, { recursive: true, force: true })
}
