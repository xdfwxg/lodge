// 回合标记：脱离进程树的子孙也要在回合收尾时被收掉。
// 真事：工具调用可以 setsid / 双 fork，孩子过继给 launchd 之后就不在进程树里了，
// 配额数不到、kill_tree 收不到。驱动启动引擎时写一行 LODGE_TURN_TAG，收尾按它扫。
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBaseClient } from '../server/base.js'

if (process.platform === 'win32') {
  console.log('turn tag: skipped (Windows keeps the tree in a Job Object)')
  process.exit(0)
}

const dir = dirname(fileURLToPath(import.meta.url))
const bin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', process.platform === 'win32' ? 'lodge-base-slice.exe' : 'lodge-base-slice')
const fakePi = join(dir, process.platform === 'win32' ? 'fake-pi.cmd' : 'fake-pi.mjs')
const port = 19300 + Math.floor(Math.random() * 300)
const baseUrl = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(join(tmpdir(), 'lodge-base-tag-'))
const workDir = mkdtempSync(join(tmpdir(), 'lodge-tag-work-'))
const proof = join(workDir, 'detached.marker')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const child = spawn(bin, ['--port', String(port), '--db', join(dataDir, 'base.db')], {
  stdio: ['ignore', 'inherit', 'inherit'],
  env: { ...process.env, LODGE_PI_BIN: fakePi, LODGE_SANDBOX: process.platform === 'darwin' ? 'on' : 'off' },
})

const waitFor = async (check, label, tries = 200) => {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return
    await sleep(100)
  }
  throw new Error(`timeout: ${label}`)
}

// 进程表里带这个回合标记的 pid：读不到环境就当没有（和基座同一个判断）。
const taggedPids = tag => {
  const marker = `LODGE_TURN_TAG=${tag}`
  const text = execFileSync('/bin/ps', ['eww', '-Ao', 'pid=,command='], { encoding: 'utf8' })
  return text
    .split('\n')
    .filter(line => line.includes(marker))
    .map(line => Number(line.trim().split(/\s+/)[0]))
    .filter(pid => Number.isInteger(pid) && pid > 1)
}

const client = createBaseClient({ baseUrl })
let turnId = ''

try {
  await waitFor(async () => {
    try {
      return (await fetch(`${baseUrl}/api/health`)).ok
    } catch {
      return false
    }
  }, 'health')

  const created = await client.createBot({
    name: '脱逃成员',
    engine: 'pi',
    settings: {
      lease: {
        scope: { read: [], write: [], exec: false, network: [] },
        tools: { native: ['read', 'bash'] },
        work: { copy: 'read-write' },
      },
    },
  })
  const bot = created.bot
  const group = (await client.createGroup({ name: '脱逃测试', memberIds: [bot.id] })).group
  await client.setupGroup(group.id, {
    action: 'complete',
    cwd: workDir,
    defaultResponder: { kind: 'member', botId: bot.id },
    followMentions: false,
  })

  const before = (await client.threadMessages(group.threadId)).messages.length
  await client.sendGroupMessage(group.id, '脱离进程树')

  // 探针不是空转：子进程真的起来了，真的带着回合标记，并在工作目录里留下了痕迹。
  await waitFor(() => existsSync(proof), 'detached child wrote its proof')
  const psLines = () => execFileSync('/bin/ps', ['eww', '-Ao', 'pid=,command='], { encoding: 'utf8' }).split('\n')
  let inherited = []
  await waitFor(() => {
    inherited = psLines().filter(line => line.includes('LODGE_TURN_TAG=') && line.includes('detached.marker'))
    return inherited.length > 0
  }, 'detached child carries the turn tag')
  const inheritedPid = Number(inherited[0].trim().split(/\s+/)[0])
  const inheritedTag = /LODGE_TURN_TAG=(\S+)/.exec(inherited[0])?.[1] ?? ''
  assert.ok(inheritedPid > 1 && inheritedTag !== '', '标记进程要能被进程表认出来')
  const alive = pid => {
    try { process.kill(pid, 0); return true } catch { return false }
  }

  let digest = null
  for (let i = 0; i < 300; i += 1) {
    const messages = (await client.threadMessages(group.threadId)).messages.slice(before)
    digest = messages.find(message => message.kind === 'digest') ?? null
    if (digest) break
    await sleep(50)
  }
  assert.ok(digest, '回合要给出终态')
  turnId = digest.digest.turnId
  assert.ok(turnId, '终态带回合身份')

  // 同一个标记就是这一回合的：脱离出去的那一个也认得出。
  assert.equal(inheritedTag, turnId, '子进程继承的标记就是这一回合的身份')
  // 收尾之后：那个 pid 和一个带标记的进程都不该留着。
  await waitFor(() => !alive(inheritedPid), 'detached child is killed').catch(() => {})
  assert.equal(alive(inheritedPid), false, `setsid 出去的子进程还活着：${inheritedPid}`)
  let left = []
  await waitFor(() => {
    left = taggedPids(turnId)
    return left.length === 0
  }, 'tagged processes are swept').catch(() => {})
  assert.deepEqual(left, [], `回合结束后仍有带标记的进程：${left.join(',')}`)
  assert.ok(existsSync(proof), '探针确实起过子进程，不是空转')

  console.log('base-rs turn tag: ok')
} finally {
  // 断言失败时不留活口：按标记再收一次。
  if (turnId !== '') {
    for (const pid of taggedPids(turnId)) {
      try { process.kill(pid, 'SIGKILL') } catch {}
    }
  }
  child.kill('SIGTERM')
  try { rmSync(dataDir, { recursive: true, force: true }) } catch {}
  try { rmSync(workDir, { recursive: true, force: true }) } catch {}
}
