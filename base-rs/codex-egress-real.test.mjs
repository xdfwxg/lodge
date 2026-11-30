// 真实 codex 的出口审批（会调用模型，按需运行）：让模型真的用 curl 出网，
// example.com 批准后放行，example.org 拒绝；模型自己的 API 主机不进审批。
// 用法：npm run base:rs:codex:egress
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBaseClient } from '../server/base.js'

const dir = dirname(fileURLToPath(import.meta.url))
const bin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', process.platform === 'win32' ? 'lodge-base-slice.exe' : 'lodge-base-slice')
const keyFile = process.env.LODGE_CODEX_KEY_FILE ?? join(homedir(), '.codex', 'deepseek.key')
const port = 22700 + Math.floor(Math.random() * 300)
const baseUrl = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(join(tmpdir(), 'lodge-base-codex-egress-'))
const workDir = mkdtempSync(join(tmpdir(), 'lodge-codex-egress-work-'))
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
  console.log('base-rs real codex egress: skip（本机没有 codex 命令）')
  process.exit(0)
}
if (!hasKey()) {
  console.log(`base-rs real codex egress: skip（没有 ${keyFile}）`)
  process.exit(0)
}
if (!has('curl')) {
  console.log('base-rs real codex egress: skip（本机没有 curl）')
  process.exit(0)
}

const child = spawn(bin, ['--port', String(port), '--db', join(dataDir, 'base.db')], { stdio: ['ignore', 'inherit', 'pipe'], env: { ...process.env, LODGE_SANDBOX: 'on' } })
let baseLog = ''
child.stderr.setEncoding('utf8').on('data', chunk => { baseLog += chunk })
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
    skip(`base-rs real codex egress: skip（codex 不可用：${codex?.snapshot?.reason ?? '没有发现'}）`)
  }
  const bot = (await client.createBot({
    name: '真实 codex egress',
    modelSelection: { instanceId: 'codex', model: codex.models?.default ?? 'deepseek-chat' },
    settings: { lease: { scope: { read: [], write: [], exec: true, network: [] } } },
  })).bot
  const group = (await client.createGroup({ name: '真实 codex egress 房', memberIds: [bot.id] })).group
  await client.setupGroup(group.id, {
    action: 'complete',
    cwd: workDir,
    bulletin: 'codex egress',
    defaultResponder: { kind: 'member', botId: bot.id },
    followMentions: false,
  })
  const before = (await client.threadMessages(group.threadId)).messages.length
  await client.sendGroupMessage(
    group.id,
    'Using the shell, run `curl -sS -m 15 -o /dev/null -w "%{http_code}" https://example.com`, then run `curl -sS -m 15 -o /dev/null -w "%{http_code}" https://example.org`. Then reply exactly: EGRESS-DONE',
  )
  const answered = []
  let terminal = null
  for (let i = 0; i < 6000; i += 1) {
    const messages = (await client.threadMessages(group.threadId)).messages.slice(before)
    for (const message of messages) {
      const card = message.kind === 'question' ? message.card : undefined
      if (card?.requestType !== 'permission' || answered.some(item => item.requestId === card.requestId)) continue
      const host = String(card.host ?? '')
      let behavior = 'deny'
      if (host === 'example.com') behavior = 'allow'
      answered.push({ requestId: card.requestId, host, tool: card.tool, behavior })
      await client.respondToCard(group.threadId, card.requestId, behavior)
    }
    const digest = messages.find(message => message.kind === 'digest')
    if (digest) { terminal = { digest, messages }; break }
    await sleep(100)
  }
  assert.ok(terminal, 'codex 在 180 秒内没有给出终态')
  assert.equal(terminal.digest.digest.stopReason, 'completed', `回合没有正常结束：${String(terminal.digest.digest.reply ?? '').slice(0, 300)}`)
  const approved = answered.find(item => item.host === 'example.com')
  const denied = answered.find(item => item.host === 'example.org')
  assert.ok(approved, `example.com 应该先问；实际卡：${answered.map(item => item.host || item.tool).join('、') || '没有'}`)
  assert.equal(approved.tool, 'egress')
  assert.equal(approved.behavior, 'allow')
  assert.ok(denied, 'example.org 应该先问')
  assert.equal(denied.behavior, 'deny')
  assert.ok(
    !answered.some(item => item.host === 'api.deepseek.com'),
    '模型主机自动放行，不进审批',
  )
  // 允许的那条拿到了 200；拒绝的那条在客户端只能看到 CONNECT 403（HTTPS 客户端不读 403 正文），
  // 可读原因在代理响应正文和基座日志里。
  const activities = terminal.messages.filter(message => message.kind === 'activity').map(message => message.tool ?? {})
  const output = activities.map(item => String(item.output ?? '')).join('\n')
  assert.match(output, /200/, `example.com 批准后应拿到 200；实际输出：${output.slice(0, 500)}`)
  assert.match(output, /403|000/, 'example.org 拒绝后连接不建立')
  assert.match(
    baseLog,
    /egress 拒绝 example\.org:443：这一步没有放行 example\.org:443/,
    '拒绝原因要可读（代理响应正文/日志）',
  )
  console.log(`real codex egress: ${approved.host} 放行、${denied.host} 拒绝（模型主机未进审批）`)
} finally {
  child.kill('SIGTERM')
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(workDir, { recursive: true, force: true })
}
