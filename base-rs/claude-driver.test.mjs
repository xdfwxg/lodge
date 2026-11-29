// claude 驱动映射：用 fake-claude 说同一套 stream-json 帧，确定性地验证终态、用量、失败、预算与进程组。
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBaseClient } from '../server/base.js'

const dir = dirname(fileURLToPath(import.meta.url))
const bin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', process.platform === 'win32' ? 'lodge-base-slice.exe' : 'lodge-base-slice')
const fakeClaude = join(dir, process.platform === 'win32' ? 'fake-claude.cmd' : 'fake-claude.mjs')
const fakePi = join(dir, process.platform === 'win32' ? 'fake-pi.cmd' : 'fake-pi.mjs')
const port = 19900 + Math.floor(Math.random() * 400)
const baseUrl = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(join(tmpdir(), 'lodge-base-claude-'))
chmodSync(fakeClaude, 0o755)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const waitFor = async (check, label, tries = 200) => {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return
    await sleep(100)
  }
  throw new Error(`timeout: ${label}`)
}

const countFakeClaude = () => {
  try {
    return execFileSync('pgrep', ['-f', fakeClaude], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .filter(Boolean)
      .length
  } catch (error) {
    return error?.status === 1 ? 0 : 0
  }
}

// 找真正跑 fake-claude 的进程（排除外层的 --supervise 看门人），返回 [pid, pgid]。
const fakeProcess = () => {
  try {
    const rows = execFileSync('ps', ['-axo', 'pid=,pgid=,command='], { encoding: 'utf8' })
      .split('\n')
      .filter(line => line.includes(fakeClaude) && !line.includes('--supervise'))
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
      LODGE_CLAUDE_BIN: fakeClaude,
      LODGE_PI_BIN: fakePi,
      LODGE_SANDBOX: 'on',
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

  // 列表只读记录，不为填表去执行用户的程序：没检查过就说不知道。
  const before = (await client.instances()).instances.find(item => item.instanceId === 'claude')
  assert.ok(before, 'claude is discovered')
  assert.equal(before.snapshot.state, 'unknown')
  assert.deepEqual(before.capabilities, {}, '没检查过就不声明能力')
  // 显式检查之后才声明可用与能力面：模型列表留空让 CLI 用自己配置。
  const instance = (await client.probeInstances(['claude'])).instances.find(item => item.instanceId === 'claude')
  assert.equal(instance.snapshot.state, 'available')
  assert.equal(instance.driverKind, 'claude')
  assert.equal(instance.models.default, '')
  assert.deepEqual(instance.models.options, [])
  assert.equal(instance.models.source, 'cli')
  // CLI 配置里声明的“小快模型”是事实：有就报出来，没有就是空串。
  assert.equal(typeof instance.models.fast, 'string')
  assert.equal(instance.capabilities?.approvalReview, false, 'v1 has no approval cards')
  assert.equal(instance.capabilities?.streaming, false, 'v1 has no content deltas')
  assert.equal(instance.capabilities?.tools, true, '工具面按租约给，引擎本身不是不能动手')
  assert.equal(instance.capabilities?.contracts, true, '能把房间的 gate 挂进回合并交回结果')

  const baseSettings = { lease: { read: [], write: [], exec: false, network: [] } }
  const echoBot = (await client.createBot({
    name: 'claude 聊天成员',
    modelSelection: { instanceId: 'claude', model: '' },
    settings: {  ...baseSettings, soul: '你是小陈，说话简短。' },
  })).bot
  const errorBot = (await client.createBot({
    name: '错误成员',
    modelSelection: { instanceId: 'claude', model: '' },
    settings: baseSettings,
  })).bot
  const noResultBot = (await client.createBot({
    name: '无终态成员',
    modelSelection: { instanceId: 'claude', model: '' },
    settings: baseSettings,
  })).bot
  const budgetBot = (await client.createBot({
    name: '预算成员',
    modelSelection: { instanceId: 'claude', model: '' },
    settings: {  ...baseSettings, lease: { budget: { maxMs: 1500 } } },
  })).bot
  // 一直不出字：不等墙上预算（一分钟够长），空闲窗口一到就停。
  // 真房：验收员的 claude 回合静默挂了 62 分钟，房间的复核超时只能替它收尸。
  const idleBot = (await client.createBot({
    name: '静默成员',
    modelSelection: { instanceId: 'claude', model: '' },
    settings: { ...baseSettings, lease: { budget: { idleMs: 1200, maxMs: 60_000 } } },
  })).bot
  // 工具在跑、期间没有输出：这是命令在干活，不是模型卡住，不能被空闲窗口停掉。
  const longToolBot = (await client.createBot({
    name: '长工具成员',
    modelSelection: { instanceId: 'claude', model: '' },
    settings: { ...baseSettings, lease: { ...baseSettings.lease, tools: { native: ['bash'] }, budget: { idleMs: 1200, maxMs: 60_000 } } },
  })).bot
  // 产品声明命令的回音窗口（toolMs）：比这条命令短就停，并说清是一条命令没跑完。
  const stuckToolBot = (await client.createBot({
    name: '卡住工具成员',
    modelSelection: { instanceId: 'claude', model: '' },
    settings: { ...baseSettings, lease: { ...baseSettings.lease, tools: { native: ['bash'] }, budget: { idleMs: 1200, toolMs: 1000, maxMs: 60_000 } } },
  })).bot
  const modelBot = (await client.createBot({
    name: '指定模型成员',
    modelSelection: { instanceId: 'claude', model: 'fake-model' },
    settings: baseSettings,
  })).bot
  // 技能正文不许进提示词：清单走 system prompt，正文由 use_skill 的 MCP 服务器现取。
  await client.importLibrarySkill('---\nname: lodge-build\n---\n# Build\n先跑最小切片。正文标记 SKILL-BODY-5150')
  await client.approveLibrarySkill('lodge-build')
  const skillBot = (await client.createBot({
    name: '技能成员',
    modelSelection: { instanceId: 'claude', model: '' },
    settings: baseSettings,
  })).bot
  await client.setBotSkills(skillBot.id, ['lodge-build'])
  // 3c. 租约给了工具：工具面照租约打开，不再是 --tools ""。
  const argsBot = (await client.createBot({
    name: '有工具的成员',
    modelSelection: { instanceId: 'claude', model: '' },
    settings: { ...baseSettings, lease: { ...baseSettings.lease, tools: { native: ['read', 'bash'] } } },
  })).bot
  const toolBot = (await client.createBot({
    name: '交方案成员',
    modelSelection: { instanceId: 'claude', model: '' },
    settings: {
      ...baseSettings,
      lease: {
        ...baseSettings.lease,
        tools: { native: ['read', 'bash'] },
        closure: { mode: 'required', tools: ['submit_plan'] },
      },
    },
  })).bot



  // 第一次说话的新成员：整段线程上下文随提示词带上。
  const contextBot = (await client.createBot({
    name: '第一次说话的成员',
    modelSelection: { instanceId: 'claude', model: '' },
    settings: { ...baseSettings, soul: '你是第一次来的人。' },
  })).bot
  // 会话续跑：同一个成员连着两回合，第二回合应当接着上一回合说，而不是从零重来。
  const resumeBot = (await client.createBot({
    name: '续跑成员',
    modelSelection: { instanceId: 'claude', model: '' },
    settings: { ...baseSettings, soul: '你是记住上下文的人。' },
  })).bot

  const group = (await client.createGroup({
    name: 'claude 契约房',
    memberIds: [echoBot.id, errorBot.id, noResultBot.id, budgetBot.id, idleBot.id, longToolBot.id, stuckToolBot.id, modelBot.id, skillBot.id, argsBot.id, toolBot.id, contextBot.id, resumeBot.id],
  })).group
  await client.setupGroup(group.id, {
    action: 'complete',
    cwd: '/tmp',
    bulletin: 'claude',
    defaultResponder: { kind: 'member', botId: echoBot.id },
    followMentions: false,
  })

  const messages = async () => (await client.threadMessages(group.threadId)).messages
  const send = (text, bot) => client.sendGroupMessage(group.id, text, { mentions: [bot.id] })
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

  // 1. 普通回合：assistant 文本累加，usage 从 result 帧取。
  let from = (await messages()).length
  await send('hello', echoBot)
  await waitSince(from, list => list.some(message => message.kind === 'text' && message.text === 'claude: hello'), 'claude text')
  await waitSince(from, list => list.some(message => message.kind === 'digest'), 'claude digest')
  const completed = await digestSince(from)
  assert.equal(completed.digest.stopReason, 'completed')
  assert.deepEqual(completed.digest.usage, { input: 11, output: 7, cacheRead: 5 })
  // 引擎自己报的模型随终态走：房间拿它核对“写着的”和“实际跑的”。
  assert.equal(completed.digest.model, 'cli-default')

  // 2. soul 走 --append-system-prompt；上下文每轮随提示词带上。
  from = (await messages()).length
  await send('系统', echoBot)
  await waitSince(from, list => list.some(message => message.kind === 'text' && message.text === 'system:你是小陈，说话简短。'), 'soul reaches claude')

  // 第一次说话才整段带房间上下文；同一成员的下一次接着自己的会话说，只补新消息（见第 8 条）。
  from = (await messages()).length
  await send('上下文', contextBot)
  await waitSince(from, list => list.some(message => message.kind === 'text'
    && String(message.text).includes('【房间最近的对话】')
    && String(message.text).includes('claude: hello')), 'thread context reaches claude')

  // 3. 命令形状：默认不传 --model；声明了模型才传；--tools 必须是空串。
  from = (await messages()).length
  await send('参数', echoBot)
  await waitSince(from, list => list.some(message => message.kind === 'text' && String(message.text).startsWith('args:')), 'default args')
  const defaultArgs = JSON.parse(String((await messages()).slice(from).find(message => String(message.text ?? '').startsWith('args:')).text).slice(5))
  assert.equal(defaultArgs.model, null, 'empty model means no --model')
  assert.equal(defaultArgs.tools, '', '--tools "" disables every tool')
  assert.equal(defaultArgs.verbose, true)
  assert.equal(defaultArgs.output, 'stream-json')
  assert.equal(defaultArgs.mcp, null, 'no skills means no MCP config')
  assert.equal(defaultArgs.strictMcp, false)
  assert.equal(defaultArgs.allowed, null)

  // 3b. 有技能时：只挂一个 use_skill 的 MCP 服务器，正文不进提示词。
  from = (await messages()).length
  await send('参数', skillBot)
  await waitSince(from, list => list.some(message => message.kind === 'text' && String(message.text).startsWith('args:')), 'skill args')
  const skillArgs = JSON.parse(String((await messages()).slice(from).find(message => String(message.text ?? '').startsWith('args:')).text).slice(5))
  assert.match(String(skillArgs.mcp), /^--mcp-config=/, 'skills bring one MCP config')
  assert.equal(skillArgs.strictMcp, true, 'only our MCP config is read')
  assert.equal(skillArgs.allowed, null, '工具按租约给，不按技能另开一张白名单')
  assert.equal(skillArgs.permission, null, '没有工具就不进权限模式')

  // 工具往返要进活动与回执：工作室靠这份回执判断交没交回。
  from = (await messages()).length
  await send('交回方案', toolBot)
  await waitSince(from, list => list.some(message => message.kind === 'digest'), 'tool turn digest')
  const toolDigest = (await digestSince(from)).digest
  assert.equal(toolDigest.stopReason, 'completed')
  // 回执带的是这次提交的全量入参：上层不用再另开一条文件通道去取。
  assert.deepEqual(toolDigest.receipt.submissions, [{
    tool: 'mcp__lodge_gate__submit_plan',
    submissionId: 'sub-1',
    input: '{"stages":[{"title":"一步"}]}',
  }])
  assert.equal(toolDigest.receipt.closure.submitted, true, '闭环能看到交回')
  assert.ok(
    (await messages()).slice(from).some(message => message.kind === 'activity' && message.tool?.name === 'mcp__lodge_gate__submit_plan'),
    '工具调用落成活动',
  )

  from = (await messages()).length
  await send('参数', argsBot)
  await waitSince(from, list => list.some(message => message.kind === 'text' && String(message.text).startsWith('args:')), 'tool args')
  const toolArgs = JSON.parse(String((await messages()).slice(from).find(message => String(message.text ?? '').startsWith('args:')).text).slice(5))
  assert.deepEqual(String(toolArgs.tools).replace('--tools=', '').split(',').sort(), ['Bash', 'Glob', 'Grep', 'Read'], '租约里的原生工具被翻译成 Claude 的工具名')
  assert.equal(toolArgs.permission, 'bypassPermissions', '非交互回合里租约给过的工具直接放行')

  from = (await messages()).length
  await send('系统', skillBot)
  await waitSince(from, list => list.some(message => message.kind === 'text' && String(message.text).startsWith('system:')), 'skill catalog')
  const skillSystem = String((await messages()).slice(from).find(message => String(message.text ?? '').startsWith('system:')).text).slice(7)
  assert.match(skillSystem, /可用的技能/, 'the catalog is listed')
  assert.match(skillSystem, /lodge-build/, 'the skill name is listed')
  assert.ok(!skillSystem.includes('SKILL-BODY-5150'), 'the body never enters the prompt')

  from = (await messages()).length
  await send('参数', modelBot)
  await waitSince(from, list => list.some(message => message.kind === 'text' && String(message.text).includes('"model":"fake-model"')), 'explicit model reaches claude')

  // 4. result.is_error → failed，原因可见。
  from = (await messages()).length
  await send('错误结果', errorBot)
  await waitSince(from, list => list.some(message => message.kind === 'notice' && String(message.text).includes('fake claude: model request failed')), 'error result surfaces')
  assert.equal((await digestSince(from)).digest.stopReason, 'failed')

  // 5. 没有 result 就退出 → failed，原因用 stderr 尾巴。
  from = (await messages()).length
  await send('无终态', noResultBot)
  await waitSince(from, list => list.some(message => message.kind === 'notice'
    && String(message.text).includes('claude 没有给出终态就退出了')
    && String(message.text).includes('connection reset before result')), 'no-result stderr reaches the terminal')
  assert.equal((await digestSince(from)).digest.stopReason, 'failed')

  // 6. 时间预算：静默回合到点停，终态写清原因，进程组收干净。
  from = (await messages()).length
  await send('慢', budgetBot)
  await waitSince(from, list => list.some(message => message.kind === 'stopped'
    && String(message.text).includes('超过时间上限')
    && String(message.text).includes('1.5 秒')), 'time budget stops a silent claude turn', 100)
  assert.equal((await digestSince(from)).digest.stopReason, 'stopped')
  await waitFor(() => countFakeClaude() === 0, 'budgeted claude processes exit', 80)

  // 6b. 空闲预算：一直不出字就停，不再等到墙上时间（这里是一分钟）。
  from = (await messages()).length
  await send('慢', idleBot)
  await waitSince(from, list => list.some(message => message.kind === 'stopped'
    && String(message.text).includes('没有动静')), 'idle budget stops a silent claude turn', 100)
  assert.equal((await digestSince(from)).digest.stopReason, 'stopped')
  await waitFor(() => countFakeClaude() === 0, 'idle claude processes exit', 80)

  // 6c. 一个工具安静地跑了两秒、没有声明命令窗口：回合照常完成，不算“没动静”。
  from = (await messages()).length
  await send('慢工具', longToolBot)
  await waitSince(from, list => list.some(message => message.kind === 'digest'), 'a long tool does not look like a stuck model', 150)
  assert.equal((await digestSince(from)).digest.stopReason, 'completed')

  // 6d. 同一个工具、声明的命令窗口只有 1 秒：停掉，说清是一条命令没跑完。
  from = (await messages()).length
  await send('慢工具', stuckToolBot)
  await waitSince(from, list => list.some(message => message.kind === 'stopped'
    && String(message.text).includes('一条命令')), 'a tool that outlives the window is stopped', 150)
  assert.match((await digestSince(from)).digest.reply, /一条命令 1 秒没跑完/)
  await waitFor(() => countFakeClaude() === 0, 'stuck tool processes exit', 80)

  // 7. SIGKILL 整个进程组：回合 failed，不留孤儿。
  from = (await messages()).length
  await send('慢', echoBot)
  await waitFor(() => fakeProcess() !== null, 'fake claude running')
  const [pid, pgid] = fakeProcess()
  process.kill(-pgid, 'SIGKILL')
  await waitSince(from, list => list.some(message => message.kind === 'notice'
    && String(message.text).includes('claude 没有给出终态就退出了')), 'killed claude surfaces')
  assert.equal((await digestSince(from)).digest.stopReason, 'failed')
  await waitFor(() => countFakeClaude() === 0, 'no claude orphan after SIGKILL', 80)
  assert.ok(pid > 0 && pgid > 0)

  // 8. 会话续跑：同一个成员的第二回合带 --resume，只补它没见过的消息；
  //    另一个成员在同一个线程里不接着别人的话说。
  //    会话目录在基座数据目录里，沙箱只放开这一份——假 CLI 能把会话写进去，这一条才成立。
  const resumeLog = join(dataDir, 'engines', resumeBot.id, 'invocations.log')
  const resumeCalls = () => (existsSync(resumeLog)
    ? readFileSync(resumeLog, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    : [])
  from = (await messages()).length
  await send('第一回合', resumeBot)
  await waitSince(from, list => list.some(message => message.kind === 'digest'), 'resume turn one', 150)
  await waitFor(() => resumeCalls().length === 1, 'turn one logged')
  assert.equal(resumeCalls()[0].argv.includes('--resume'), false, 'the first turn starts from zero')
  from = (await messages()).length
  await send('第二回合', resumeBot)
  await waitSince(from, list => list.some(message => message.kind === 'digest'), 'resume turn two', 150)
  await waitFor(() => resumeCalls().length === 2, 'turn two logged')
  const second = resumeCalls()[1]
  const resumeAt = second.argv.indexOf('--resume')
  assert.ok(resumeAt >= 0, 'the second turn resumes the session')
  assert.equal(second.argv[resumeAt + 1], 'fake-claude-session')
  // 续跑时不再重发它自己上一回合说过的话：那段对话已经在会话里，只补新消息。
  assert.equal(second.prompt.includes('claude: 第一回合'), false, 'a resumed turn never replays its own words')
  // 同一线程里第一次说话的成员不带续跑旗标，整段上下文照带。
  const contextCalls = readFileSync(join(dataDir, 'engines', contextBot.id, 'invocations.log'), 'utf8')
    .trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  assert.equal(contextCalls[0].argv.includes('--resume'), false)
  assert.equal(contextCalls[0].prompt.includes('【房间最近的对话】'), true)

  // 正常完结也不留进程。
  await waitFor(() => countFakeClaude() === 0, 'claude processes exit after turns', 80)
  console.log('base-rs claude driver: ok')
} finally {
  child.kill('SIGTERM')
  rmSync(dataDir, { recursive: true, force: true })
}
