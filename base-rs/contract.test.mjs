// 薄基座的 HTTP 契约：用 Lodge 自己的 base client 和 engine 适配器打一遍切片端点。
// 这里证明协议形状和三类边缘：审批卡往返、中断终态、SSE 断线重放。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBaseClient } from '../server/base.js'
import { isBaseFrame } from '../shared/base-contract.js'
import { createEngine } from '../server/engine.js'

const dir = dirname(fileURLToPath(import.meta.url))
const bin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', process.platform === 'win32' ? 'lodge-base-slice.exe' : 'lodge-base-slice')
const port = 18000 + Math.floor(Math.random() * 1000)
const baseUrl = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(join(tmpdir(), 'lodge-base-'))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const child = spawn(
  bin,
  ['--port', String(port), '--db', join(dataDir, 'base.db'), '--fake'],
  { stdio: ['ignore', 'inherit', 'inherit'] },
)

const waitFor = async (check, label, tries = 100) => {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return
    await sleep(100)
  }
  throw new Error(`timeout: ${label}`)
}

// 原始 SSE 读取：验证 last-event-id 重放，也验证 hello 这条命名的开场帧。
const readSse = async ({ lastEventId = null, until = null, signal }) => {
  const response = await fetch(`${baseUrl}/api/events`, {
    headers: {
      accept: 'text/event-stream',
      ...(lastEventId === null ? {} : { 'last-event-id': lastEventId }),
    },
    signal,
  })
  assert.equal(response.ok, true)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const frames = []
  let hello = null
  let buffer = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let cut
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, cut)
      buffer = buffer.slice(cut + 2)
      const name = block.split('\n').find(line => line.startsWith('event:'))?.slice(6).trim() ?? ''
      const id = block.split('\n').find(line => line.startsWith('id:'))?.slice(3).trim() ?? null
      const data = block
        .split('\n')
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trimStart())
        .join('\n')
      if (name === 'hello' && data !== '') {
        hello = { named: true, ...JSON.parse(data) }
        continue
      }
      if (data === '' || id === null) continue
      let frame
      try {
        frame = JSON.parse(data)
      } catch {
        continue
      }
      frames.push({ id, frame })
      if (until !== null && until(frames)) return { frames, hello }
    }
  }
  return { frames, hello }
}

try {
  await waitFor(async () => {
    try {
      const response = await fetch(`${baseUrl}/api/health`)
      return response.ok
    } catch {
      return false
    }
  }, 'health')

  const client = createBaseClient({ baseUrl })
  const engine = createEngine({ client })

  const health = await (await fetch(`${baseUrl}/api/health`)).json()
  assert.equal(health.egress, 'proxy', 'the base serves a proxy by default')
  assert.equal(typeof health.egress_blocked, 'number')
  if (process.platform === 'darwin') assert.equal(health.box, 'on')

  const instances = await client.instances()
  assert.equal(instances.instances[0].instanceId, 'fake')

  const bot = (await client.createBot({
    name: '验收员',
    engine: 'fake',
    settings: { lease: { tools: { deny: [] } } },
  })).bot
  assert.equal(typeof bot.id, 'string')

  const bootstrap = await client.bootstrap()
  assert.ok(bootstrap.bots.some(item => item.id === bot.id))

  const group = (await client.createGroup({ name: '契约房', memberIds: [bot.id] })).group
  assert.equal(typeof group.id, 'string')
  assert.equal(typeof group.threadId, 'string')

  await client.setupGroup(group.id, {
    action: 'complete',
    cwd: '/tmp',
    bulletin: '契约',
    defaultResponder: { kind: 'member', botId: bot.id },
    followMentions: false,
  })
  await client.patchGroupTask(group.id, group.threadId, { title: '契约' })

  // holds 是投递边界：往返要真，被叫停的成员不能被一条消息重新叫起来。
  await client.setGroupHold(group.id, bot.id, true)
  const held = (await client.bootstrap()).groups.find(item => item.id === group.id)
  assert.equal(held?.holds?.[bot.id], true)
  await assert.rejects(() => client.sendGroupMessage(group.id, '被叫停'), /base 409/)
  await client.setGroupHold(group.id, bot.id, false)

  // 技能库：名字来自前言，同名不覆盖；分配要写进 bot，名字不在库里就拒绝。
  const imported = await client.importLibrarySkill('---\nname: contract-skill\n---\n# 契约技能\n先说结论。')
  assert.equal(imported.name, 'contract-skill')
  const duplicate = await client.importLibrarySkill('---\nname: contract-skill\n---\n# 覆盖尝试\n')
  assert.equal(duplicate.created, false)
  assert.equal(
    (await client.skillsLibrary()).skills.find(skill => skill.name === 'contract-skill')?.enabled,
    false,
  )
  await client.approveLibrarySkill('contract-skill')
  assert.equal(
    (await client.skillsLibrary()).skills.find(skill => skill.name === 'contract-skill')?.enabled,
    true,
  )
  assert.match((await client.readLibrarySkill('contract-skill')).text, /先说结论/)
  await client.setBotSkills(bot.id, ['contract-skill'])
  await assert.rejects(() => client.setBotSkills(bot.id, ['missing-skill']), /base 404/)
  assert.equal((await client.readLibrarySkill('contract-skill')).text.includes('先说结论'), true)
  const config = await (await fetch(`${baseUrl}/api/config`)).json()
  assert.equal(config.features.skillsLibrary, true)

  // MCP 注册表：建、停用、改、删都是往返；PATCH 不能把启动参数抹掉。
  const createdMcp = await client.createMcpServer({ name: 'gate', command: process.execPath, args: ['-e', 'x'] })
  assert.ok(createdMcp.servers.some(server => server.name === 'gate' && server.enabled === true))
  await client.patchMcpServer('gate', { enabled: false })
  assert.equal((await client.mcpServers()).servers.find(server => server.name === 'gate')?.enabled, false)
  assert.equal((await client.mcpServers()).servers.find(server => server.name === 'gate')?.command, process.execPath)
  await client.updateMcpServer('gate', { command: 'node', args: ['a.js'], enabled: true })
  assert.equal((await client.mcpServers()).servers.find(server => server.name === 'gate')?.command, 'node')
  await client.deleteMcpServer('gate')
  assert.equal((await client.mcpServers()).servers.some(server => server.name === 'gate'), false)

  // 附件：名字由基座生成，读回来字节和类型一致；路径穿越的名字一律不认。
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const image = await client.uploadImage(png, 'image/png')
  assert.match(image.path, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/)
  const readBack = await client.attachment(image.path)
  assert.deepEqual(readBack.bytes, png)
  assert.equal(readBack.mime, 'image/png')
  const file = await client.uploadFile(Buffer.from('hello'), 'notes.txt', 'text/plain')
  assert.equal(file.name, 'notes.txt')
  assert.match(file.path, /\.txt$/)
  await assert.rejects(() => client.attachment('../etc/passwd'), /base 404/)

  // 事件要经 engine 的归一化，才是 Lodge 真正消费的形状；只看原始帧会假绿。
  const events = []
  let connected = false
  const unsubscribe = engine.subscribe({
    roomId: group.id,
    sessionRef: group.threadId,
    onEvent: event => events.push(event),
    onState: state => { if (state.connected === true) connected = true },
  })
  await waitFor(() => connected, 'events connected')

  // 1. 普通回合：delta + 文本 + digest。
  const sent = await client.sendGroupMessage(group.id, '你好')
  assert.equal(typeof sent.message?.id, 'string')
  await waitFor(
    () => events.some(event => event.type === 'message' && event.message?.kind === 'text' && event.message.text === 'echo: 你好'),
    'echo text',
  )
  await waitFor(() => events.some(event => event.type === 'message' && event.message?.kind === 'turn'), 'echo digest')
  // digest 的耗时来自回合起点；写死 0 会让每个回合在界面上都显示 0.0s。
  const echoTurn = events.find(event => event.type === 'message' && event.message?.kind === 'turn')
  assert.equal(typeof echoTurn.message.turn?.durationMs, 'number', 'digest carries durationMs')
  assert.ok(echoTurn.message.turn.durationMs >= 0, 'durationMs is not negative')
  assert.ok(events.some(event => event.type === 'delta' && event.delta === 'echo: '), 'runtime delta reaches the engine')

  // 同一个 sendId 重投：返回同一份受理，不再起第二个回合。
  const dupFirst = await client.sendGroupMessage(group.id, '只跑一次', { sendId: 'dup-send-1' })
  await waitFor(
    () => events.some(event => event.type === 'message' && event.message?.text === 'echo: 只跑一次'),
    'duplicate-send echo',
  )
  const dupSecond = await client.sendGroupMessage(group.id, '只跑一次', { sendId: 'dup-send-1' })
  assert.equal(dupSecond.message?.id, dupFirst.message?.id, 'the retry gets the original receipt')
  assert.equal(dupSecond.message?.sendId, 'dup-send-1')
  await sleep(800)
  const dupEchoes = (await client.threadMessages(group.threadId)).messages
    .filter(message => message.kind === 'text' && message.text === 'echo: 只跑一次')
  assert.equal(dupEchoes.length, 1, 'the duplicate send did not start a second turn')

  // 点名路由：群里有两位时，mentions 决定谁回答。
  const second = (await client.createBot({
    name: '第二位',
    engine: 'fake',
    settings: { lease: { tools: { deny: [] } } },
  })).bot
  await client.patchGroup(group.id, { memberIds: [bot.id, second.id] })
  await client.sendGroupMessage(group.id, '点你', { mentions: [second.id] })
  await waitFor(
    () => events.some(event => event.type === 'message' && event.message?.text === 'echo: 点你' && event.message?.authorRef === second.id),
    'mentioned member answers',
  )

  // 没接入的驱动诚实失败，不静默换模型。claude 与 codex 已接入，这里用仍未接入的 gemini。
  const unsupported = (await client.createBot({
    name: '未接入',
    engine: 'gemini',
    settings: { lease: { tools: { deny: [] } } },
  })).bot
  await client.patchGroup(group.id, { memberIds: [bot.id, second.id, unsupported.id] })
  const beforeUnsupported = events.length
  const unsupportedFirst = await client.sendGroupMessage(group.id, '你来', { mentions: [unsupported.id], sendId: 'failed-retry-1' })
  await waitFor(
    () => events.slice(beforeUnsupported).some(event => event.type === 'message' && /还没有接入/.test(String(event.message?.text ?? ''))),
    'unsupported driver fails honestly',
  )
  // 失败不是“已受理”：同一 sendId 的下一次尝试要真的重跑，不能被幂等收据永远挡住。
  const unsupportedSecond = await client.sendGroupMessage(group.id, '你来', { mentions: [unsupported.id], sendId: 'failed-retry-1' })
  assert.notEqual(unsupportedSecond.message?.id, unsupportedFirst.message?.id, 'a failed send can be retried')
  await waitFor(
    () => events.slice(beforeUnsupported).filter(event => /还没有接入/.test(String(event.message?.text ?? ''))).length >= 2,
    'the retry runs',
  )

  // 2. 审批卡：真实工具名、回答前不结束、只能回答一次。
  await client.sendGroupMessage(group.id, '权限:bash')
  await waitFor(
    () => events.some(event => event.type === 'message' && event.message?.card?.requestType === 'permission'),
    'permission card',
  )
  const cardEvent = events.find(event => event.type === 'message' && event.message?.card?.requestType === 'permission')
  assert.equal(cardEvent.message.card.tool, 'bash')
  assert.equal(cardEvent.message.card.action, 'exec')
  assert.equal(cardEvent.message.text.includes('Allow'), false)
  const cardIndex = events.indexOf(cardEvent)
  await sleep(300)
  assert.equal(
    events.slice(cardIndex + 1).some(event => event.type === 'message' && event.message?.kind === 'turn'),
    false,
    'the turn waits for the answer',
  )
  const requestId = cardEvent.message.card.requestId
  await engine.answerCard({ sessionRef: group.threadId, requestId, behavior: 'allow' })
  await waitFor(
    () => events.slice(cardIndex).some(event => event.type === 'message' && event.message?.text === '已允许 bash'),
    'allowed turn text',
  )
  await waitFor(
    () => events.slice(cardIndex).some(event => event.type === 'message' && event.message?.kind === 'turn'),
    'allowed turn digest',
  )
  await assert.rejects(
    () => engine.answerCard({ sessionRef: group.threadId, requestId, behavior: 'allow' }),
    /base 404/,
  )

  // 3. 中断：有终态、没有后续正文、下一回合照常。
  const beforeInterrupt = events.length
  await client.sendGroupMessage(group.id, '慢')
  await sleep(200)
  await engine.interruptBot(bot.id)
  await waitFor(
    () => events.slice(beforeInterrupt).some(event => event.type === 'message' && event.message?.text === '已停下'),
    'interrupt terminal text',
  )
  const terminalIndex = events.findIndex(event => event.type === 'message' && event.message?.text === '已停下')
  await sleep(500)
  assert.equal(
    events.slice(terminalIndex + 1).some(event => event.type === 'message' && event.message?.kind === 'text'),
    false,
    'no text after the interrupt terminal state',
  )
  await client.sendGroupMessage(group.id, '再来')
  await waitFor(
    () => events.some(event => event.type === 'message' && event.message?.text === 'echo: 再来'),
    'turn after interrupt',
  )

  // 4. SSE 断线重放：只补缺失、顺序不变、id 单调。
  const firstController = new AbortController()
  const first = await readSse({
    until: list => list.some(item => item.frame.message?.text === 'echo: 你好'),
    signal: firstController.signal,
  })
  const firstFrames = first.frames
  assert.equal(first.hello?.named, true, 'hello 必须是 `event: hello`：不带名时客户端认不出续传结论和缺口')
  assert.equal(first.hello?.resumed, false, '没有游标就是从头开始')
  assert.ok(firstFrames.length > 0)
  // 真实基座发出的每条帧都要过接缝契约：种类、路由字段、消息/事件/群的形状。
  for (const item of firstFrames) assert.equal(isBaseFrame(item.frame), true, JSON.stringify(item.frame).slice(0, 200))
  const cursorId = firstFrames[firstFrames.length - 1].id
  assert.match(cursorId, /^[^:]+:\d+$/)
  firstController.abort()
  await sleep(100)

  await client.sendGroupMessage(group.id, '重放验证')
  await waitFor(async () => {
    const page = await client.threadMessages(group.threadId)
    return page.messages.some(message => message.text === 'echo: 重放验证')
  }, 'replay message in history')

  const secondController = new AbortController()
  const replayStream = await readSse({
    lastEventId: cursorId,
    until: list => list.some(item => item.frame.message?.text === 'echo: 重放验证'),
    signal: secondController.signal,
  })
  const replayed = replayStream.frames
  secondController.abort()
  for (const item of replayed) assert.equal(isBaseFrame(item.frame), true, JSON.stringify(item.frame).slice(0, 200))
  assert.equal(replayStream.hello?.resumed, true, '带同一个 streamId 的游标要能续上')
  const cursorSeq = Number(cursorId.split(':').pop())
  const seqs = replayed.map(item => Number(item.id.split(':').pop()))
  assert.ok(seqs.every(seq => seq > cursorSeq), 'replay starts after the cursor')
  assert.deepEqual(seqs, [...new Set(seqs)], 'no duplicated frames')
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), 'frames keep their order')

  const messages = await client.threadMessages(group.threadId)
  assert.ok(messages.messages.length >= 1)

  unsubscribe()
  await client.patchGroup(group.id, { memberIds: [] })
  await client.deleteGroup(group.id)
  await client.deleteBot(bot.id)
  console.log('base-rs contract: ok')
} finally {
  child.kill('SIGTERM')
  rmSync(dataDir, { recursive: true, force: true })
}
