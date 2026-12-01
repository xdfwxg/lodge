// 越界即事实：严格档里读到边界外的路径，房间时间线要出现一条归属这一回合的事实。
// 机制是自己实现的：给 deny 规则打回合标签，`log stream` 读沙箱报告，就绪/收尾 marker 保证归属。
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBaseClient } from '../server/base.js'

if (process.platform !== 'darwin') {
  console.log('denial capture: skipped (macOS only)')
  process.exit(0)
}

const dir = dirname(fileURLToPath(import.meta.url))
const bin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', 'lodge-base-slice')
const fakePi = join(dir, 'fake-pi.mjs')
const port = 19600 + Math.floor(Math.random() * 300)
const baseUrl = `http://127.0.0.1:${port}`
const root = mkdtempSync(join(tmpdir(), 'lodge-deny-root-'))
const home = mkdtempSync(join(homedir(), '.lodge-deny-home-'))
const work = join(root, 'work')
mkdirSync(work, { recursive: true })
// 边界外的路径放在真实 HOME 里：严格档只放开这一回合的工作副本和一次性 HOME。
const outside = mkdtempSync(join(homedir(), '.lodge-deny-outside-'))
const secret = join(outside, 'secret.txt')
writeFileSync(secret, 'top secret')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const child = spawn(bin, ['--port', String(port), '--db', join(root, 'base.db')], {
  stdio: ['ignore', 'inherit', 'inherit'],
  env: {
    ...process.env,
    HOME: home,
    LODGE_SANDBOX: 'on',
    LODGE_WORK_ROOTS: root,
    LODGE_PI_BIN: fakePi,
  },
})

const waitFor = async (check, label, tries = 200) => {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return
    await sleep(100)
  }
  throw new Error(`timeout: ${label}`)
}

const client = createBaseClient({ baseUrl })

try {
  await waitFor(async () => {
    try {
      return (await fetch(`${baseUrl}/api/health`)).ok
    } catch {
      return false
    }
  }, 'health')

  const created = await client.createBot({
    name: '越界探针',
    engine: 'pi',
    settings: {
      lease: {
        scope: { read: [], write: [], exec: false, network: [] },
        tools: { native: ['read', 'bash'] },
        work: { copy: 'read-write' },
        profile: 'strict',
        network: 'proxy',
        // 和工作室的租约一样：拒绝要变成这一回合的事实。
        denials: true,
      },
    },
  })
  const bot = created.bot
  const group = (await client.createGroup({ name: '越界测试', memberIds: [bot.id] })).group
  await client.setupGroup(group.id, {
    action: 'complete',
    cwd: work,
    defaultResponder: { kind: 'member', botId: bot.id },
    followMentions: false,
  })

  const before = (await client.threadMessages(group.threadId)).messages.length
  await client.sendGroupMessage(group.id, `读兄弟:${secret}`)

  let digest = null
  let denials = []
  for (let i = 0; i < 200; i += 1) {
    const messages = (await client.threadMessages(group.threadId)).messages.slice(before)
    digest = messages.find(message => message.kind === 'digest') ?? digest
    denials = messages.filter(message => message.meta?.kind === 'denial')
    if (digest && denials.some(message => message.meta.target === secret)) break
    await sleep(100)
  }
  const denial = denials.find(message => message.meta.target === secret)

  // 回合本身照常收尾：越界事实不阻塞回合。
  assert.ok(digest, '回合要给出终态')
  assert.equal(digest.digest.stopReason, 'completed', `回合没有正常完成：${digest.digest.reply}`)
  const reply = (await client.threadMessages(group.threadId)).messages
    .slice(before)
    .find(message => String(message.text ?? '').startsWith('sibling:'))
  assert.match(String(reply?.text ?? ''), /sibling:denied:EPERM|sibling:denied:EACCES/, '引擎确实去读了，而且被边界挡下')

  // 事实：一条归属这一回合的拒绝，写清试过什么。
  assert.ok(denial, '边界挡住了读，时间线里要有一条拒绝事实')
  assert.equal(denial.turnId, digest.digest.turnId, '拒绝归属这一回合')
  assert.equal(denial.meta.operation, 'file-read-data')
  assert.equal(denial.meta.target, secret)
  assert.match(denial.text, /被运行限制挡住/)
  assert.ok(denial.text.includes(secret), `事实要说清试过哪个路径：${denial.text}`)
  // 时间线只留数据层面的越界：引擎启动的系统探测不进来。
  for (const fact of denials) {
    assert.match(fact.meta.operation, /^(file|network|process)-/, `不是越界的事实进了时间线：${fact.text}`)
  }

  // 收尾之后不留看日志的进程：捕获越界不该给机器留孤儿。
  const streamAlive = () => execFileSync('/bin/ps', ['-Ao', 'pid=,command='], { encoding: 'utf8' })
    .split('\n')
    .some(row => row.includes('log stream') && row.includes(`lodge-deny-${digest.digest.turnId}`))
  let leaked = true
  for (let i = 0; i < 50; i += 1) {
    leaked = streamAlive()
    if (!leaked) break
    await sleep(100)
  }
  assert.equal(leaked, false, '回合收尾后还留着 log stream 进程')

  console.log('base-rs denial capture: ok')
} finally {
  child.kill('SIGTERM')
  try { rmSync(root, { recursive: true, force: true }) } catch {}
  try { rmSync(home, { recursive: true, force: true }) } catch {}
  try { rmSync(outside, { recursive: true, force: true }) } catch {}
}
