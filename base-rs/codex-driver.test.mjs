// codex 驱动映射：用 fake-codex 说同一套 `codex exec --json` 事件，确定性地验证
// 终态、用量、失败、凭据注入、预算与进程组。
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBaseClient } from '../server/base.js'

const dir = dirname(fileURLToPath(import.meta.url))
const bin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', process.platform === 'win32' ? 'lodge-base-slice.exe' : 'lodge-base-slice')
const fakeCodex = join(dir, process.platform === 'win32' ? 'fake-codex.cmd' : 'fake-codex.mjs')
const fakePi = join(dir, process.platform === 'win32' ? 'fake-pi.cmd' : 'fake-pi.mjs')
const port = 20400 + Math.floor(Math.random() * 400)
const baseUrl = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(join(tmpdir(), 'lodge-base-codex-'))
const keyFile = join(dataDir, 'deepseek.key')
const fakeKey = 'sk-fake-codex-key'
chmodSync(fakeCodex, 0o755)
// 文件带一个尾换行：驱动要去掉它，再只注入给 codex 子进程。
writeFileSync(keyFile, `${fakeKey}\n`, { mode: 0o600 })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const waitFor = async (check, label, tries = 200) => {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return
    await sleep(100)
  }
  throw new Error(`timeout: ${label}`)
}

const countFakeCodex = () => {
  try {
    return execFileSync('pgrep', ['-f', fakeCodex], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .filter(Boolean)
      .length
  } catch {
    return 0
  }
}

// 找真正跑 fake-codex 的进程（排除外层的 --supervise 看门人），返回 [pid, pgid]。
const fakeProcess = () => {
  try {
    const rows = execFileSync('ps', ['-axo', 'pid=,pgid=,command='], { encoding: 'utf8' })
      .split('\n')
      .filter(line => line.includes(fakeCodex) && !line.includes('--supervise'))
    const row = rows[0]?.trim()
    if (!row) return null
    const [pid, pgid] = row.split(/\s+/)
    return [Number(pid), Number(pgid)]
  } catch {
    return null
  }
}

const child = spawn(
  bin,
  ['--port', String(port), '--db', join(dataDir, 'base.db')],
  {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...process.env,
      LODGE_CODEX_BIN: fakeCodex,
      LODGE_CODEX_KEY_FILE: keyFile,
      LODGE_PI_BIN: fakePi,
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

  // 列表只读记录：没检查过不冒充可用；检查通过后模型报 DeepSeek Chat。
  const before = (await client.instances()).instances.find(item => item.instanceId === 'codex')
  assert.ok(before, 'codex is discovered')
  assert.equal(before.snapshot.state, 'unknown')
  const instance = (await client.probeInstances(['codex'])).instances.find(item => item.instanceId === 'codex')
  assert.equal(instance.snapshot.state, 'available')
  assert.equal(instance.driverKind, 'codex')
  // 模型不进公开形状。
  assert.equal(instance.models, undefined)
  assert.equal(instance.capabilities?.approvalReview, false, 'v1 has no approval cards')
  assert.equal(instance.capabilities?.images, false, 'v1 has no image input')
  assert.equal(instance.capabilities?.tools, true, '能改文件、跑命令')
  assert.equal(instance.capabilities?.contracts, true, '房间的 gate 能挂进回合并交回结果')

  const baseSettings = { lease: { read: [], write: [], exec: false, network: [] } }
  // 一个真实的 MCP 服务器声明：命令形状里要能看见“自动批准”这条配置。
  await client.createMcpServer({ name: 'probe', command: 'node', args: ['/tmp/probe.js'], enabled: true })
  const bot = async (name, settings = {}) => (await client.createBot({
    name,
    engine: 'codex',
    settings: { ...baseSettings, ...settings },
  })).bot
  const echoBot = await bot('codex 聊天成员', { soul: '你是小陈，说话简短。' })
  const errorBot = await bot('错误成员')
  const noResultBot = await bot('无终态成员')
  const errorItemBot = await bot('错误项成员')
  const budgetBot = await bot('预算成员', { lease: { budget: { maxMs: 1500 } } })
  // 一直不出字：不等墙上预算（一分钟够长），空闲窗口一到就停。
  const idleBot = await bot('静默成员', { lease: { budget: { idleMs: 1200, maxMs: 60_000 } } })
  // 工具在跑、期间没有输出：这是命令在干活，不是模型卡住，不能被空闲窗口停掉。
  const longToolBot = await bot('长工具成员', { lease: { budget: { idleMs: 1200, maxMs: 60_000 } } })
  // 产品声明命令的回音窗口（toolMs）：比这条命令短就停。
  const stuckToolBot = await bot('卡住工具成员', { lease: { budget: { idleMs: 1200, toolMs: 1000, maxMs: 60_000 } } })
  const keyBot = await bot('凭据成员')
  // 技能正文不进提示词：清单进提示词，正文由一个只有 use_skill 的 MCP 服务器现取。
  await client.importLibrarySkill('---\nname: lodge-build\n---\n# Build\n先跑最小切片。正文标记 SKILL-BODY-6260')
  await client.approveLibrarySkill('lodge-build')
  const skillBot = await bot('技能成员')
  await client.setBotSkills(skillBot.id, ['lodge-build'])
  const toolBot = await bot('交方案成员', {
    lease: {
      ...baseSettings.lease,
      closure: { mode: 'required', tools: ['submit_plan'] },
    },
  })
  const mcpBot = await bot('MCP 成员', {
    lease: { ...baseSettings.lease, mcp: { servers: ['probe'] } },
  })

  const group = (await client.createGroup({
    name: 'codex 契约房',
    memberIds: [echoBot.id, errorBot.id, noResultBot.id, errorItemBot.id, budgetBot.id, idleBot.id, longToolBot.id, stuckToolBot.id, keyBot.id, skillBot.id, toolBot.id, mcpBot.id],
  })).group
  await client.setupGroup(group.id, {
    action: 'complete',
    cwd: '/tmp',
    bulletin: 'codex',
    defaultResponder: { kind: 'member', botId: echoBot.id },
    followMentions: false,
  })

  const messages = async () => (await client.threadMessages(group.threadId)).messages
  const send = (text, target) => client.sendGroupMessage(group.id, text, { mentions: [target.id] })
  const waitSince = async (from, check, label, tries) => {
    await waitFor(async () => {
      const list = await messages()
      return check(list.slice(from), list)
    }, label, tries)
  }
  const digestSince = async from => {
    const list = await messages()
    return list.slice(from).find(message => message.kind === 'digest')
  }

  // 1. 普通回合：多条 agent_message 累加；非致命的 item.type=error 告警不把回合判死；
  //    usage 从 turn.completed 映射（input / cached_input / output）。
  let from = (await messages()).length
  await send('hello', echoBot)
  await waitSince(from, list => list.some(message => message.kind === 'text' && message.text === 'codex: hello'), 'codex text')
  await waitSince(from, list => list.some(message => message.kind === 'digest'), 'codex digest')
  const completed = await digestSince(from)
  assert.equal(completed.digest.stopReason, 'completed')
  // 第一次没有会话：如实记“新建”，不是假装续上。
  assert.equal(completed.digest.session?.resumed, false)
  assert.equal(completed.digest.session?.reason, 'new')

  // 工具往返：MCP 与本地命令都落成活动；gate 的提交号进回执，闭环才算交回。
  from = (await messages()).length
  await send('交回方案', toolBot)
  await waitSince(from, list => list.some(message => message.kind === 'digest'), 'tool turn digest')
  const toolDigest = (await digestSince(from)).digest
  assert.equal(toolDigest.stopReason, 'completed')
  // 回执带的是这次提交的全量入参：上层不用再另开一条文件通道去取。
  assert.deepEqual(toolDigest.receipt.submissions, [{
    tool: 'mcp__lodge_gate__submit_plan',
    submissionId: 'sub-9',
    input: '{"stages":[{"title":"一步"}]}',
  }])
  assert.equal(toolDigest.receipt.closure.submitted, true, '闭环能看到交回')
  const toolMessages = (await messages()).slice(from)
  assert.ok(toolMessages.some(message => message.kind === 'activity' && message.tool?.name === 'mcp__lodge_gate__submit_plan'))
  assert.ok(toolMessages.some(message => message.kind === 'activity' && message.tool?.name === 'bash'))
  assert.equal(toolDigest.toolCalls, 2, '工具次数进终态')
  assert.deepEqual(completed.digest.usage, { input: 11, output: 7, cacheRead: 5 })

  // 2. 命令形状：只读沙箱、JSONL、跳过 git 检查、DeepSeek provider 配置、模型名都到 CLI。
  from = (await messages()).length
  await send('参数', echoBot)
  await waitSince(from, list => list.some(message => message.kind === 'text' && String(message.text).startsWith('args:')), 'command shape')
  const args = JSON.parse(String((await messages()).slice(from).find(message => String(message.text ?? '').startsWith('args:')).text).slice(5))
  assert.equal(args.model, 'deepseek-chat')
  // 基座有沙箱时它才是边界，codex 不再套自己的；没有基座沙箱（如 Linux CI）时，codex 用自己的只读档。
  assert.equal(
    args.sandbox,
    process.platform === 'darwin' ? 'danger-full-access' : 'read-only',
    'codex nests its own sandbox only when the base provides none',
  )

  assert.equal(args.json, true, 'events are JSONL')
  assert.equal(args.skipGitRepoCheck, true)
  assert.equal(args.provider, 'deepseek')
  assert.equal(args.providerName, 'DeepSeek')
  assert.equal(args.providerBaseUrl, 'https://api.deepseek.com/v1')
  assert.equal(args.providerEnvKey, 'DEEPSEEK_API_KEY')
  assert.equal(args.providerWireApi, 'responses', 'this codex version only accepts responses')
  // 这一回合是 echoBot 的第二回合：rollout 还在，驱动用 `exec resume <id>` 接着讲。
  assert.equal(args.resumed, true, 'a later turn resumes the same codex thread')
  assert.equal(args.session, 'fake-codex-thread', 'resume carries the thread id')
  assert.match(String(args.codexHome), /engines[\\/][^\\/]+[\\/]codex$/, 'each member keeps one persistent CODEX_HOME')
  assert.equal(args.skillFile, false, 'no skills means no skill directory')

  // 2a. MCP：exec 里没人能批工具调用，交给 codex 的服务器必须声明自动批准。
  from = (await messages()).length
  await send('参数', mcpBot)
  await waitSince(from, list => list.some(message => message.kind === 'text' && String(message.text).startsWith('args:')), 'mcp args')
  const mcpArgs = JSON.parse(String((await messages()).slice(from).find(message => String(message.text ?? '').startsWith('args:')).text).slice(5))
  assert.equal(mcpArgs.mcpApprovalApprove, 'approve', 'exec 里没人能批 MCP；交给 codex 的服务器要声明自动批准')

  // 2b. 有技能时：技能按目录放进这个成员自己的 CODEX_HOME，清单和正文都由 codex 自己管。
  from = (await messages()).length
  await send('参数', skillBot)
  await waitSince(from, list => list.some(message => message.kind === 'text' && String(message.text).startsWith('args:')), 'skill home')
  const skillArgs = JSON.parse(String((await messages()).slice(from).find(message => String(message.text ?? '').startsWith('args:')).text).slice(5))
  assert.equal(skillArgs.skillFile, true, 'the skill lands in the member CODEX_HOME')
  assert.equal(skillArgs.skillBody, true, 'the body is on disk, not in the prompt')

  from = (await messages()).length
  await send('系统', skillBot)
  await waitSince(from, list => list.some(message => message.kind === 'text' && String(message.text).startsWith('system:')), 'soul only')
  const skillPrompt = String((await messages()).slice(from).find(message => String(message.text ?? '').startsWith('system:')).text).slice(7)
  // 渐进披露门禁：正文落盘，提示词里既没有正文，也没有基座替 codex 编的清单。
  assert.ok(!skillPrompt.includes('SKILL-BODY-6260'), 'the body never enters the prompt')
  assert.ok(!skillPrompt.includes('lodge-build'), 'the catalog is the engine\'s own, not ours')

  // 3. soul 与房间上下文随提示词一起给（codex 没有 --append-system-prompt）。
  from = (await messages()).length
  await send('系统', echoBot)
  await waitSince(from, list => list.some(message => message.kind === 'text'
    && String(message.text).includes('system:')
    && String(message.text).includes('你是小陈，说话简短。')), 'soul reaches codex')

  // 续跑只补会话没见过的那一段：自己的上一句已经在引擎会话里，不再重放。
  from = (await messages()).length
  await send('上下文', echoBot)
  await waitSince(from, list => list.some(message => message.kind === 'text' && String(message.text).startsWith('context:')), 'resumed prompt')
  const resumedPrompt = String((await messages()).slice(from).find(message => String(message.text ?? '').startsWith('context:')).text).slice(8)
  assert.ok(resumedPrompt.includes('【这一轮】'))
  assert.ok(!resumedPrompt.includes('codex: hello'), 'a resumed turn does not replay its own earlier reply')

  // 4. 凭据：从 0600 文件读出、去掉尾换行，只注入给 codex 子进程。
  from = (await messages()).length
  await send('密钥', keyBot)
  await waitSince(from, list => list.some(message => message.kind === 'text' && message.text === `key:${fakeKey}`), 'deepseek key reaches codex')

  // 5. 顶层 error 且没有 turn.completed → failed，原因可见。
  from = (await messages()).length
  await send('错误结果', errorBot)
  await waitSince(from, list => list.some(message => message.kind === 'notice' && String(message.text).includes('codex 报告失败：fake codex: model request failed')), 'error result surfaces')
  assert.equal((await digestSince(from)).digest.stopReason, 'failed')

  // 上一回合没结算（水位是空的）：仍用同一会话续跑，但把完整上下文重发一遍——重复几条比丢几条安全。
  from = (await messages()).length
  await send('系统', errorBot)
  await waitSince(from, list => list.some(message => message.kind === 'digest'), 'failed session turn digest')
  const errorSystem = (await messages()).slice(from).find(message => message.kind === 'text' && String(message.text).startsWith('system:'))
  // 正常的续跑只带增量（没有【上下文】）；水位为空时必须把线程上下文重发一遍。
  assert.ok(String(errorSystem?.text ?? '').includes('【上下文】'), 'a session without a watermark re-sends the thread context')
  assert.equal((await digestSince(from)).digest.session?.resumed, true)

  // 6. 只有 error item、没有 turn.completed 就退出 → failed，原因用 item 的 message。
  from = (await messages()).length
  await send('错误项', errorItemBot)
  await waitSince(from, list => list.some(message => message.kind === 'notice' && String(message.text).includes('codex 报告失败：fake codex: tool exploded')), 'error item is a terminal failure only without turn.completed')
  assert.equal((await digestSince(from)).digest.stopReason, 'failed')

  // 7. 没有 turn.completed 就退出 → failed，原因用 stderr 尾巴。
  from = (await messages()).length
  await send('无终态', noResultBot)
  await waitSince(from, list => list.some(message => message.kind === 'notice'
    && String(message.text).includes('codex 没有给出终态就退出了')
    && String(message.text).includes('connection reset before turn.completed')), 'no-terminal stderr reaches the terminal')
  const noTerminal = (await digestSince(from)).digest
  assert.equal(noTerminal.stopReason, 'failed')
  // 引擎自己的输出尾部随回执走：卡住时能直接看到最后几句话。
  assert.ok(noTerminal.outputTail?.stderr?.some(line => line.includes('connection reset before turn.completed')),
    'stderr tail rides in the digest')
  assert.ok(noTerminal.outputTail?.stdout?.length > 0, 'stdout tail rides in the digest')

  // 8. 时间预算：静默回合到点停，终态写清原因，进程组收干净。
  from = (await messages()).length
  await send('慢', budgetBot)
  await waitSince(from, list => list.some(message => message.kind === 'stopped'
    && String(message.text).includes('超过时间上限')
    && String(message.text).includes('1.5 秒')), 'time budget stops a silent codex turn', 100)
  assert.equal((await digestSince(from)).digest.stopReason, 'stopped')
  await waitFor(() => countFakeCodex() === 0, 'budgeted codex processes exit', 80)

  // 9. SIGKILL 整个进程组：回合 failed，不留孤儿。
  from = (await messages()).length
  await send('慢', echoBot)
  await waitFor(() => fakeProcess() !== null, 'fake codex running')
  const [pid, pgid] = fakeProcess()
  process.kill(-pgid, 'SIGKILL')
  await waitSince(from, list => list.some(message => message.kind === 'notice'
    && String(message.text).includes('codex 没有给出终态就退出了')), 'killed codex surfaces')
  assert.equal((await digestSince(from)).digest.stopReason, 'failed')
  await waitFor(() => countFakeCodex() === 0, 'no codex orphan after SIGKILL', 80)
  assert.ok(pid > 0 && pgid > 0)

  // 正常完结也不留进程。
  await waitFor(() => countFakeCodex() === 0, 'codex processes exit after turns', 80)
  console.log('base-rs codex driver: ok')
} finally {
  child.kill('SIGTERM')
  rmSync(dataDir, { recursive: true, force: true })
}
