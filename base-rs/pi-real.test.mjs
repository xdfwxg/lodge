// 真实 pi 冒烟（会调用模型，按需运行）：普通回合 + 中断终态。
// 用法：npm run base:rs:pi:real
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
const port = 20500 + Math.floor(Math.random() * 300)
const baseUrl = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(join(tmpdir(), 'lodge-base-pi-real-'))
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
  { stdio: ['ignore', 'inherit', 'inherit'] },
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
  const engine = createEngine({ client })
  // 列表本身不执行程序；真实回合之外，显式检查一次才声明可用。
  const pi = (await client.probeInstances(['pi'])).instances.find(instance => instance.instanceId === 'pi')
  assert.ok(pi, 'pi is discovered')
  assert.equal(pi.snapshot.state, 'available', 'pi is available')
  console.log(`pi real: ${pi.version ?? 'version unknown'} ${pi.models?.default ?? ''}`)

  const bot = (await client.createBot({
    name: '真实 pi',
    modelSelection: { instanceId: 'pi', model: pi.models?.default ?? '' },
    settings: { lease: { scope: { read: [], write: [], exec: false, network: [] } } },
  })).bot
  const group = (await client.createGroup({ name: '真实 pi 房', memberIds: [bot.id] })).group
  await client.setupGroup(group.id, {
    action: 'complete',
    cwd: '/tmp',
    bulletin: 'pi 冒烟',
    defaultResponder: { kind: 'member', botId: bot.id },
    followMentions: false,
  })

  await client.sendGroupMessage(group.id, 'Reply with exactly: ok')
  await waitFor(async () => {
    const messages = (await client.threadMessages(group.threadId)).messages
    return messages.some(message => message.kind === 'text' && /ok/i.test(String(message.text ?? '')))
  }, 'real pi reply', 600)
  const first = (await client.threadMessages(group.threadId)).messages
  const reply = first.find(message => message.kind === 'text')
  const digest = first.find(message => message.kind === 'digest')
  assert.ok(digest?.digest?.usage, 'digest carries usage')
  console.log(`real pi reply: ${String(reply.text).slice(0, 120)} (in=${digest.digest.usage.input} out=${digest.digest.usage.output})`)

  // 严格档的真实回合：假 HOME + 读白名单下，引擎仍要能登录、调模型、跑 shell。
  // 真房：严格档成为默认后，规划师的 bash 和判定工具一调就错——这条冒烟就是那道门。
  const workDir = mkdtempSync(join(tmpdir(), 'lodge-pi-strict-'))
  const strictBot = (await client.createBot({
    name: '严格成员',
    modelSelection: { instanceId: 'pi', model: pi.models?.default ?? '' },
    settings: {
      cwd: workDir,
      lease: {
        profile: 'strict',
        tools: { native: ['bash'] },
        work: { copy: 'read-write' },
        scope: { read: [], write: [], exec: false, network: [] },
      },
    },
  })).bot
  await client.patchGroup(group.id, { memberIds: [bot.id, strictBot.id] })
  const beforeStrict = (await client.threadMessages(group.threadId)).messages.length
  await client.sendGroupMessage(group.id, 'Reply with exactly: ok', { mentions: [strictBot.id] })
  await waitFor(async () => {
    const messages = (await client.threadMessages(group.threadId)).messages
    return messages.slice(beforeStrict).some(message => message.kind === 'text' && /ok/i.test(String(message.text ?? '')))
  }, 'strict pi reply', 900)

  // 严格档里真实跑一条 shell：bash 工具要用得了，输出要能回来。
  const beforeShell = (await client.threadMessages(group.threadId)).messages.length
  await client.sendGroupMessage(group.id, '用 bash 跑 `pwd` 和 `echo lodge-strict-ok`，把两行输出原样回给我。', { mentions: [strictBot.id] })
  await waitFor(async () => {
    const messages = (await client.threadMessages(group.threadId)).messages
    return messages.slice(beforeShell).some(message => message.kind === 'text' && String(message.text ?? '').includes('lodge-strict-ok'))
  }, 'strict pi shell', 900)
  console.log('real pi strict shell: ok')

  // 严格档 + 判定工具：上一轮真房卡住的最后一步。
  // 旧链路里每次成功的工具调用都会往 /tmp 的 spool 写一份入参，写失败就回 ok:false；
  // 现在回执自带入参、不再写文件，这条冒烟证明门禁服务器在严格档里真的能交回方案。
  const gateScript = join(dir, '..', 'server', 'crew', 'gate', 'mcp-server.js')
  const repoRoot = join(dir, '..')
  await client.createMcpServer({
    name: 'lodge_gate',
    command: process.execPath,
    args: [gateScript],
    enabled: true,
    gated: false,
    readRoots: [repoRoot],
  })
  const gateWork = mkdtempSync(join(tmpdir(), 'lodge-pi-gate-'))
  const gateBot = (await client.createBot({
    name: '严格门禁',
    modelSelection: { instanceId: 'pi', model: pi.models?.default ?? '' },
    settings: {
      cwd: gateWork,
      lease: {
        profile: 'strict',
        // 产品在建房时把判定工具声明成“契约工具”（lease.tools.contract），调用不弹审批卡；这里照抄同一份声明。
        tools: { native: ['bash'], contract: ['mcp__lodge_gate__'] },
        work: { copy: 'read-write' },
        mcp: { servers: ['lodge_gate'] },
        scope: { read: [], write: [], exec: false, network: [] },
      },
    },
  })).bot
  await client.patchGroup(group.id, { memberIds: [bot.id, strictBot.id, gateBot.id] })
  const planArgs = JSON.stringify({
    contract: {
      outcomes: [{
        id: 'run',
        statement: '能跑',
        observable: '命令退出码为 0',
        acceptance: { kind: 'evidence', examples: [{ input: 'echo ok', expect: 'ok' }] },
      }],
      boundaries: ['只改 src/run.js'],
      nonGoals: ['不做界面'],
    },
    plan: {
      stages: [{
        title: '实现',
        deliverable: 'src/run.js 能跑',
        clauseIds: ['run'],
        packages: [{ title: '实现', files: ['src/run.js'], clauseIds: ['run'] }],
      }],
    },
    crew: { executors: [{ engine: 'pi', model: pi.models?.default ?? 'x' }] },
  })
  const beforeGate = (await client.threadMessages(group.threadId)).messages.length
  const dumpGate = async label => {
    const messages = (await client.threadMessages(group.threadId)).messages.slice(beforeGate)
    console.log(`strict gate (${label}):`, JSON.stringify(messages.map(message => ({
      kind: message.kind,
      text: String(message.text ?? '').slice(0, 300),
      meta: message.meta?.kind ?? null,
      ok: message.meta?.ok ?? null,
      submissions: message.digest?.receipt?.submissions ?? null,
    })), null, 1))
  }
  await client.sendGroupMessage(
    group.id,
    `调用判定工具 lodge_gate_submit_plan（工具列表里可能显示成 mcp__lodge_gate__submit_plan），把下面这份方案原样作为参数提交；不要改内容，不要跑别的命令：\n${planArgs}`,
    { mentions: [gateBot.id] },
  )
  try {
    await waitFor(async () => {
      const messages = (await client.threadMessages(group.threadId)).messages
      return messages.slice(beforeGate).some(message => {
        const submissions = message?.digest?.receipt?.submissions
        return Array.isArray(submissions) && submissions.some(item => String(item?.tool ?? '').includes('submit_plan'))
      })
    }, 'strict gate submit_plan', 1800)
  } catch (error) {
    await dumpGate('timeout')
    throw error
  }
  console.log('real pi strict gate: ok')

  await client.sendGroupMessage(
    group.id,
    'Write a 3000 word essay about the history of tea. Do not stop early.',
  )
  await sleep(1200)
  await engine.interruptBot(bot.id)
  await waitFor(async () => {
    const messages = (await client.threadMessages(group.threadId)).messages
    return messages.some(message => message.text === '已停下')
  }, 'real pi interrupt terminal')
  const after = (await client.threadMessages(group.threadId)).messages
  const stop = after.findIndex(message => message.text === '已停下')
  assert.equal(
    after.slice(stop + 1).filter(message => message.kind === 'text').length,
    0,
    'no text after real pi interrupt',
  )
  console.log('base-rs real pi: ok')
} finally {
  child.kill('SIGTERM')
  rmSync(dataDir, { recursive: true, force: true })
}
