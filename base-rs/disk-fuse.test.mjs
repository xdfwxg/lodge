// 回合写盘保险丝：慢慢写到一个回合的写预算之外，看门狗必须整组停掉，并把理由写进回执。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBaseClient } from '../server/base.js'
import { createEngine } from '../server/engine.js'

const dir = dirname(fileURLToPath(import.meta.url))
const bin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', process.platform === 'win32' ? 'lodge-base-slice.exe' : 'lodge-base-slice')
const fakePi = join(dir, process.platform === 'win32' ? 'fake-pi.cmd' : 'fake-pi.mjs')
const port = 19200 + Math.floor(Math.random() * 400)
const baseUrl = `http://127.0.0.1:${port}`
const work = mkdtempSync(join(tmpdir(), 'lodge-disk-fuse-work-'))
const dataDir = mkdtempSync(join(tmpdir(), 'lodge-disk-fuse-'))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const waitFor = async (check, label, tries = 300) => {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return
    await sleep(100)
  }
  throw new Error(`timeout: ${label}`)
}

if (process.platform !== 'darwin') {
  console.log('disk fuse: skipped (macOS only)')
  process.exit(0)
}

// 写预算调到 64 MB：探针写 96 MB，几秒内就会被拦下。
const child = spawn(bin, ['--port', String(port), '--db', join(dataDir, 'base.db')], {
  stdio: ['ignore', 'inherit', 'inherit'],
  env: {
    ...process.env,
    LODGE_PI_BIN: fakePi,
    LODGE_SANDBOX: 'on',
    LODGE_TURN_DISK_BYTES: String(64 * 1024 * 1024),
  },
})

try {
  await waitFor(async () => {
    try {
      return (await fetch(`${baseUrl}/api/health`)).ok
    } catch {
      return false
    }
  }, 'health')

  const client = createBaseClient({ baseUrl })
  const engine = createEngine({ client })
  const bot = (await client.createBot({
    name: '写盘成员',
    engine: 'pi',
    settings: { cwd: work, lease: { tools: { native: [] } } },
  })).bot
  const group = (await client.createGroup({ name: '写盘房', memberIds: [bot.id] })).group
  await client.setupGroup(group.id, {
    action: 'complete',
    cwd: work,
    bulletin: '写盘',
    defaultResponder: { kind: 'member', botId: bot.id },
    followMentions: false,
  })

  const digests = []
  const unsubscribe = engine.subscribe({
    roomId: group.id,
    sessionRef: group.threadId,
    onEvent: event => {
      if (event.type === 'message' && event.message?.kind === 'turn') digests.push(event.message.turn)
    },
  })
  await client.sendGroupMessage(group.id, '写盘')
  await waitFor(() => digests.length > 0, 'disk digest', 400)

  const turn = digests.at(-1)
  assert.equal(turn.stopReason, 'stopped')
  assert.match(String(turn.reply ?? ''), /磁盘/)
  unsubscribe?.()
  console.log('base-rs disk fuse: ok')
} finally {
  child.kill('SIGTERM')
  rmSync(work, { recursive: true, force: true })
  rmSync(dataDir, { recursive: true, force: true })
}
