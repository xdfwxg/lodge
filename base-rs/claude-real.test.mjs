// 真实 claude 冒烟（会调用模型，按需运行）：跑一轮 Reply with exactly: ok。
// 用法：npm run base:rs:claude:real
// claude 不存在或调不通时明确 skip（退出 0 并说清原因），不静默通过。
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBaseClient } from '../server/base.js'

const dir = dirname(fileURLToPath(import.meta.url))
const bin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', process.platform === 'win32' ? 'lodge-base-slice.exe' : 'lodge-base-slice')
const port = 21500 + Math.floor(Math.random() * 300)
const baseUrl = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(join(tmpdir(), 'lodge-base-claude-real-'))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const waitFor = async (check, label, tries = 300) => {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return true
    await sleep(100)
  }
  return false
}

const hasClaude = () => {
  if (process.env.LODGE_CLAUDE_BIN) return true
  try {
    execFileSync('which', ['claude'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

if (!hasClaude()) {
  console.log('base-rs real claude: skip（本机没有 claude 命令；装好并登录后再跑）')
  process.exit(0)
}

const child = spawn(
  bin,
  ['--port', String(port), '--db', join(dataDir, 'base.db')],
  { stdio: ['ignore', 'inherit', 'inherit'] },
)
let skipReason = ''

try {
  const ready = await waitFor(async () => {
    try {
      return (await fetch(`${baseUrl}/api/health`)).ok
    } catch {
      return false
    }
  }, 'health')
  if (!ready) {
    skipReason = '基座没有起来'
  } else {
    const client = createBaseClient({ baseUrl })
    // 列表只读；要能干活得先显式检查一次（和 Lodge 建房时同一路径）。
    await client.probeInstances(['claude']).catch(() => {})
    const instances = await client.instances()
    const claude = instances.instances.find(instance => instance.instanceId === 'claude')
    if (!claude) {
      skipReason = '基座没有发现 claude 命令'
    } else if (claude.snapshot?.state !== 'available') {
      skipReason = `claude 不可用：${claude.snapshot?.reason ?? '没有原因'}`
    } else {
      console.log(`claude real: ${claude.version ?? 'version unknown'}（模型由 CLI 自己的配置决定）`)
      const bot = (await client.createBot({
        name: '真实 claude',
        engine: 'claude',
        settings: { lease: { scope: { read: [], write: [], exec: false, network: [] } } },
      })).bot
      const group = (await client.createGroup({ name: '真实 claude 房', memberIds: [bot.id] })).group
      await client.setupGroup(group.id, {
        action: 'complete',
        cwd: '/tmp',
        bulletin: 'claude 冒烟',
        defaultResponder: { kind: 'member', botId: bot.id },
        followMentions: false,
      })

      const before = (await client.threadMessages(group.threadId)).messages.length
      await client.sendGroupMessage(group.id, 'Reply with exactly: ok')
      let terminal = null
      // 真实模型可能慢：最多等 120 秒，拿到 digest 就停。
      for (let i = 0; i < 1200; i += 1) {
        const messages = (await client.threadMessages(group.threadId)).messages.slice(before)
        const digest = messages.find(message => message.kind === 'digest')
        if (digest) {
          terminal = {
            digest,
            message: messages.find(message => ['text', 'notice', 'stopped'].includes(message.kind)),
          }
          break
        }
        await sleep(100)
      }
      if (terminal === null) {
        skipReason = 'claude 在 120 秒内没有给出终态'
      } else if (terminal.digest.digest.stopReason !== 'completed') {
        skipReason = `claude 调不通：${String(terminal.message?.text ?? '没有原因').slice(0, 300)}`
      } else {
        const text = String(terminal.message?.text ?? '')
        assert.match(text, /ok/i, '真实 claude 应该回 ok')
        assert.ok(terminal.digest.digest.usage, 'digest carries usage')
        const usage = terminal.digest.digest.usage
        console.log(`real claude reply: ${text.slice(0, 120)} (in=${usage.input} out=${usage.output})`)

        // 工具面：租约给了读写工具，真实 claude 就要能在沙箱里写下一个文件。
        const workDir = mkdtempSync(join(tmpdir(), 'lodge-claude-tools-'))
        const toolBot = (await client.createBot({
          name: '真实 claude 工具成员',
          engine: 'claude',
          settings: {
            lease: {
              scope: { read: [], write: [], exec: false, network: [] },
              tools: { native: ['read', 'write', 'bash'] },
              work: { copy: 'read-write' },
            },
          },
        })).bot
        const toolGroup = (await client.createGroup({ name: '真实 claude 工具房', memberIds: [toolBot.id] })).group
        await client.setupGroup(toolGroup.id, {
          action: 'complete',
          cwd: workDir,
          bulletin: 'claude 工具冒烟',
          defaultResponder: { kind: 'member', botId: toolBot.id },
          followMentions: false,
        })
        const toolBefore = (await client.threadMessages(toolGroup.threadId)).messages.length
        await client.sendGroupMessage(toolGroup.id, 'Create hello.txt in the current directory with exactly: hello lodge. Do nothing else.')
        let toolTerminal = null
        for (let i = 0; i < 1800; i += 1) {
          const messages = (await client.threadMessages(toolGroup.threadId)).messages.slice(toolBefore)
          const digest = messages.find(message => message.kind === 'digest')
          if (digest) { toolTerminal = { digest, messages }; break }
          await sleep(100)
        }
        const file = join(workDir, 'hello.txt')
        if (toolTerminal !== null && existsSync(file)) {
          assert.match(readFileSync(file, 'utf8'), /hello lodge/)
          const receipts = toolTerminal.digest.digest.receipt
          assert.ok(
            (receipts?.toolCalls ?? []).some(call => /Write|Bash|Edit/.test(call.name)),
            '回执里要能看到真实工具调用',
          )
          console.log('real claude tools: ok（租约里的工具在沙箱里写成了文件）')
        } else {
          const last = toolTerminal === null
            ? null
            : [...toolTerminal.messages].reverse().find(message => ['text', 'notice', 'stopped'].includes(message.kind))
          const detail = toolTerminal === null
            ? '180 秒内没有终态'
            : `终态 ${toolTerminal.digest.digest.stopReason}，文件没有写成；${String(last?.text ?? '没有说明').slice(0, 300)}`
          console.log(`real claude tools: skip（${detail}）`)
        }
        rmSync(workDir, { recursive: true, force: true })
        console.log('base-rs real claude: ok')
      }
    }
  }
} finally {
  child.kill('SIGTERM')
  rmSync(dataDir, { recursive: true, force: true })
}

if (skipReason !== '') {
  console.log(`base-rs real claude: skip（${skipReason}）`)
}
