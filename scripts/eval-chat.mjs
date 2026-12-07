// 真实基座群聊探针：借一间聊天室的成员 bot，建临时群，问一句，确认只回答、不使用工具。
// 需要 Lodge 与基座都在运行；没有可用聊天室时自己建一间，结束时归档删除（--keep 保留现场）。
import { DatabaseSync } from 'node:sqlite'
import { join, resolve } from 'node:path'
import { ROOM_CHAT_BULLETIN } from '../server/crew/room-chat.js'
import { isExecutor } from '../server/crew/room-members.js'
import { pickChatRoom } from './eval-chat-room.mjs'
import { DEFAULT_LODGE_URL, DEFAULT_BASE_URL } from '../shared/ports.js'

const baseUrl = process.env.CREW_BASE_URL ?? DEFAULT_BASE_URL
const lodgeUrl = (process.env.LODGE_URL ?? DEFAULT_LODGE_URL).replace(/\/+$/, '')
const stateUrl = process.env.LODGE_STATE_URL ?? `${DEFAULT_LODGE_URL}/api/state`
const dataDir = resolve(process.env.CREW_DATA_DIR ?? '.data')
const roomArg = process.argv.find(arg => arg.startsWith('--room='))?.slice('--room='.length)
const keep = process.argv.includes('--keep')
const timeoutMs = Number(process.env.LODGE_EVAL_CHAT_TIMEOUT_MS ?? 90_000)
// 开发服务器只接受带动作令牌的写请求；探针自己建房、收尾时也要用。
const actionToken = typeof process.env.LODGE_ACTION_TOKEN === 'string' && process.env.LODGE_ACTION_TOKEN.trim() !== ''
  ? process.env.LODGE_ACTION_TOKEN.trim()
  : null

const json = async (url, options = {}) => {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15_000) })
  const body = await response.text()
  if (!response.ok) throw new Error(`${response.status} ${url}: ${body.slice(0, 300)}`)
  return body === '' ? null : JSON.parse(body)
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const lodgeJson = async (url, options = {}) => json(url, {
  ...options,
  headers: {
    ...(options.headers ?? {}),
    ...(actionToken === null ? {} : { 'x-lodge-action': actionToken }),
  },
})

// 公开状态会剥掉身体引用；本地评测只读数据库拿内部引用，不给 UI 开泄漏口。
const readRooms = () => {
  const database = new DatabaseSync(join(dataDir, 'crew.db'), { readOnly: true })
  try {
    return database.prepare('SELECT payload FROM room').all().map(row => JSON.parse(row.payload))
  } finally {
    database.close()
  }
}
const hasMemberBots = room => (room?.members ?? []).some(member => (
  typeof member?.body?.ref === 'string' && member.body.ref !== ''
))
// 干净的评测环境里没有聊天室：探针自己建一间，用完归档删除。
const createChatRoom = async () => {
  const created = await lodgeJson(`${lodgeUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      goal: '聊天探针：确认成员会直接回答，不调用工具',
      name: `评测聊天室 ${new Date().toISOString().slice(0, 19)}`,
      roomType: 'chat',
    }),
  })
  const room = created?.room ?? null
  if (room === null) throw new Error('建房没有返回房间')
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    const current = readRooms().find(item => item.id === room.id)
    if (current !== undefined && hasMemberBots(current)) {
      // 聊天室建房后会自动开场；探针用临时群，先停掉这一轮，别和它抢同一个 bot。
      await lodgeJson(`${lodgeUrl}/api/rooms/${room.id}/interrupt`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }).catch(() => {})
      const quietBy = Date.now() + 30_000
      let latest = current
      while (Date.now() < quietBy) {
        latest = readRooms().find(item => item.id === room.id) ?? latest
        if (latest?.chat?.running !== true) break
        await sleep(1_000)
      }
      return latest
    }
    await sleep(1_000)
  }
  throw new Error(`聊天室 ${room.id} 没有等到成员 bot`)
}
let createdRoomId = null
let rooms = readRooms()
const picked = pickChatRoom(rooms, roomArg)
let room
if (picked.error !== undefined && roomArg === undefined) {
  room = await createChatRoom()
  createdRoomId = room.id
} else if (picked.error !== undefined) {
  throw new Error(picked.error)
} else {
  room = picked.room
}
const roomState = await json(stateUrl)
const publicRooms = roomState.rooms ?? []
const visible = publicRooms.find(item => item.id === room.id)
if (visible === undefined) throw new Error(`房间 ${room.id} 不在 Lodge 状态里`)
const members = (room.members ?? []).map(member => member.body?.ref).filter(ref => typeof ref === 'string' && ref !== '')
const lead = (room.members ?? []).find(member => member.role === 'lead' || member.roleKind === 'planner')
// 聊天室的成员是参与者，没有执行官角色；探针问的是“一位成员能不能只回答”。
const speaker = (room.members ?? []).find(isExecutor) ??
  (room.members ?? []).find(member => member.role === 'worker' && typeof member.name === 'string' && member.name !== '')
const speakerName = speaker?.name
if (typeof speakerName !== 'string' || speakerName === '') throw new Error('房间没有可提问的成员')
const executor = speakerName

let group = null
try {
  const created = await json(`${baseUrl}/api/groups`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: `Lodge chat eval ${Date.now()}`, memberIds: members }),
  })
  group = created.group ?? created
  await json(`${baseUrl}/api/groups/${group.id}/setup`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      action: 'complete',
      cwd: room.repoPath ?? '/tmp',
      bulletin: ROOM_CHAT_BULLETIN,
      defaultResponder: { kind: 'auto', fallbackBotId: lead?.body?.ref ?? members[0] },
    }),
  })
  const sent = await json(`${baseUrl}/api/groups/${group.id}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: `@${executor} 20个字告诉我你能干啥` }),
  })
  const deadline = Date.now() + timeoutMs
  let messages = []
  let reply = null
  while (Date.now() < deadline) {
    const page = await json(`${baseUrl}/api/threads/${group.threadId}/messages?limit=50`)
    messages = page.messages ?? []
    // 基座的消息角色是 agent（旧接口叫 bot）；临时群里只有受邀成员，@ 谁就由谁回答。
    // 不依赖 from.name：它可能只是显示名，识别靠“发送之后、这个群里的 agent 文本”。
    reply = [...messages].reverse().find(message => (
      message.kind === 'text' &&
      (message.role === 'agent' || message.role === 'bot') &&
      (message.at ?? 0) >= (sent.message?.at ?? 0)
    ))
    if (reply !== undefined) break
    await sleep(1_000)
  }
  const after = messages.filter(message => (message.at ?? 0) >= (sent.message?.at ?? 0))
  // 近期工作摘要等上下文注入也会写成 activity；只把已知工具名/MCP 调用算作工具使用。
  const toolNames = new Set(['Bash', 'Read', 'Write', 'Edit', 'MultiEdit', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Task', 'Agent', 'TodoWrite', 'NotebookEdit'])
  const activity = after.filter(message => (
    message.kind === 'activity' &&
    typeof message.tool?.name === 'string' &&
    (toolNames.has(message.tool.name) || /^mcp[_:]/.test(message.tool.name))
  ))
  if (reply === undefined) {
    console.error('messages since send:', JSON.stringify(after.slice(-12).map(message => ({
      kind: message.kind,
      role: message.role,
      from: message.from?.name,
      text: typeof message.text === 'string' ? message.text.slice(0, 80) : undefined,
      error: message.error?.message ?? message.error,
    })), null, 2))
    throw new Error('执行者没有在时限内回答')
  }
  if (activity.length > 0) throw new Error(`聊天回合使用了工具：${JSON.stringify(activity, null, 2).slice(0, 1200)}`)
  console.log('PASS chat answer:', reply.text.trim())
  console.log('PASS tools used:', activity.length)
} finally {
  if (group !== null && !keep) {
    await fetch(`${baseUrl}/api/groups/${group.id}`, { method: 'DELETE' }).catch(() => {})
  }
  if (createdRoomId !== null && !keep) {
    // 先停轮再删：删房会回收成员 bot，下一间探针房还要重新建。
    await lodgeJson(`${lodgeUrl}/api/rooms/${createdRoomId}/archive`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ archived: true }),
    }).catch(() => {})
    await lodgeJson(`${lodgeUrl}/api/rooms/${createdRoomId}/delete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }).catch(() => {})
  }
}

