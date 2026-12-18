#!/usr/bin/env node
// 狼人杀裁判 MCP：每个席位一份，只读本席位目录下的 turn.json，只把动作追加到 actions.jsonl。
// 它不保存游戏状态、不知道别人的身份；真正裁决由裁判进程按同一份规则校验。
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const SEAT_DIR = resolve(process.env.WEREWOLF_SEAT_DIR || process.cwd())
const STATE_DIR = join(SEAT_DIR, '.werewolf')
const TURN_FILE = join(STATE_DIR, 'turn.json')
const ACTIONS_FILE = join(STATE_DIR, 'actions.jsonl')

const TOOLS = [
  {
    name: 'wolf_observe',
    description: '查看你此刻能看到的对局状态：你的身份、存活玩家、公开发言和投票记录，以及只有你知道的夜间信息。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'wolf_speak',
    description: '白天公开发言。每个白天发言回合只能提交一次；提交后本回合发言即记录，再调用会被拒绝。',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', minLength: 1, maxLength: 600, description: '公开发言正文' } },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'wolf_wolf_speak',
    description: '夜间在狼队频道说一句话，只有狼人队友能看到。可选，说完仍须提交 wolf_night 击杀目标。',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', minLength: 1, maxLength: 400, description: '狼队频道消息' } },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'wolf_night',
    description: '提交夜间动作：狼人用 kill 选择击杀目标；预言家用 check 查验一名玩家；女巫用 save 使用解药、poison 毒杀一名玩家、或 pass 不用药。target 填席位号（1 开始）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'kill / check / save / poison / pass，按你此刻可用动作填写' },
        target: { type: 'integer', minimum: 1, description: '目标席位号（1 开始）；save/pass 不需要' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'wolf_vote',
    description: '白天投票放逐一名存活玩家。target 填席位号（1 开始），不能投自己。',
    inputSchema: {
      type: 'object',
      properties: { target: { type: 'integer', minimum: 1, description: '要放逐的席位号（1 开始）' } },
      required: ['target'],
      additionalProperties: false,
    },
  },
]

const readTurn = () => {
  try {
    if (!existsSync(TURN_FILE)) return null
    const parsed = JSON.parse(readFileSync(TURN_FILE, 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

const acceptedActions = turnId => {
  if (!existsSync(ACTIONS_FILE)) return []
  try {
    return readFileSync(ACTIONS_FILE, 'utf8')
      .split('\n')
      .filter(line => line.trim() !== '')
      .map(line => {
        try { return JSON.parse(line) } catch { return null }
      })
      .filter(item => item !== null && item.turnId === turnId)
  } catch {
    return []
  }
}

const appendAction = action => {
  mkdirSync(STATE_DIR, { recursive: true })
  appendFileSync(ACTIONS_FILE, `${JSON.stringify(action)}\n`)
}

const reply = (id, result) => ({ jsonrpc: '2.0', id, result })
const failure = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } })
const toolFailure = (id, text) => reply(id, { content: [{ type: 'text', text }], isError: true })
const toolOk = (id, text) => reply(id, { content: [{ type: 'text', text }], isError: false })

const allowedTargetsText = targets => (Array.isArray(targets) && targets.length > 0 ? targets.join('、') : '没有')

const callTool = (id, params) => {
  const name = typeof params?.name === 'string' ? params.name : ''
  const args = params?.arguments ?? params?.input ?? {}
  const turn = readTurn()
  if (turn === null) return toolFailure(id, '现在没有轮到你行动：裁判还没有发出这一回合。')
  if (!Array.isArray(turn.tools) || !turn.tools.includes(name)) {
    return toolFailure(id, `当前阶段不能使用 ${name || '空工具'}；可用工具：${(turn.tools ?? []).join('、') || '无'}。`)
  }
  if (name === 'wolf_observe') {
    const view = {
      ...(turn.view ?? {}),
      turn: {
        required: turn.required,
        tools: turn.tools,
        allowed: turn.allowed ?? {},
      },
    }
    return toolOk(id, JSON.stringify(view, null, 2))
  }
  const turnId = turn.turnId
  const existing = acceptedActions(turnId)
  const sameType = existing.filter(item => item.type === name)
  if (name === 'wolf_speak' || name === 'wolf_wolf_speak') {
    if (sameType.length > 0) return toolFailure(id, '本回合已经提交过这条消息，不能重复提交。')
    const text = typeof args.text === 'string' ? args.text.trim() : ''
    if (text === '') return toolFailure(id, '消息不能为空。')
    const max = name === 'wolf_speak' ? 600 : 400
    if (text.length > max) return toolFailure(id, `消息最多 ${max} 字。`)
    appendAction({ turnId, seat: turn.seat, type: name, text, at: Date.now() })
    return toolOk(id, name === 'wolf_speak' ? '发言已记录。' : '狼队频道已收到。')
  }
  if (name === 'wolf_vote') {
    if (sameType.length > 0) return toolFailure(id, '本回合已经投过票了，不能改票。')
    const targets = turn.allowed?.wolf_vote?.targets ?? []
    const target = Number(args.target)
    if (!Number.isInteger(target) || !targets.includes(target)) {
      return toolFailure(id, `投票目标必须是存活的其他玩家：${allowedTargetsText(targets)}。`)
    }
    appendAction({ turnId, seat: turn.seat, type: name, target, at: Date.now() })
    return toolOk(id, `已投给 ${target} 号。`)
  }
  if (name === 'wolf_night') {
    if (sameType.length > 0) return toolFailure(id, '本回合已经提交过夜间动作了，不能改。')
    const allowed = turn.allowed?.wolf_night ?? { actions: [], targets: [] }
    const action = typeof args.action === 'string' ? args.action.trim() : ''
    if (!allowed.actions.includes(action)) {
      return toolFailure(id, `当前可用夜间动作：${allowed.actions.join('、') || '无'}。`)
    }
    if (action === 'save' || action === 'pass') {
      appendAction({ turnId, seat: turn.seat, type: name, action, at: Date.now() })
      return toolOk(id, action === 'save' ? '已使用解药。' : '已选择不用药。')
    }
    const targets = allowed.targets ?? []
    const target = Number(args.target)
    if (!Number.isInteger(target) || !targets.includes(target)) {
      return toolFailure(id, `目标必须是可选席位：${allowedTargetsText(targets)}。`)
    }
    appendAction({ turnId, seat: turn.seat, type: name, action, target, at: Date.now() })
    return toolOk(id, `已提交：${action} → ${target} 号。`)
  }
  return toolFailure(id, `未知工具：${name}`)
}

export const handleMessage = message => {
  if (message === null || typeof message !== 'object' || message.jsonrpc !== '2.0') return null
  const method = typeof message.method === 'string' ? message.method : ''
  const id = message.id
  if (method === 'notifications/initialized') return null
  if (id === undefined && method.startsWith('notifications/')) return null
  if (method === 'initialize') {
    const version = typeof message.params?.protocolVersion === 'string' && message.params.protocolVersion !== ''
      ? message.params.protocolVersion
      : '2024-11-05'
    return reply(id, {
      protocolVersion: version,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'werewolf-referee', version: '0.1.0' },
    })
  }
  if (method === 'ping') return reply(id, {})
  if (method === 'tools/list') {
    const turn = readTurn()
    const allowed = Array.isArray(turn?.tools) ? new Set(turn.tools) : null
    const tools = allowed === null ? TOOLS : TOOLS.filter(tool => allowed.has(tool.name))
    return reply(id, { tools })
  }
  if (method === 'tools/call') return callTool(id, message.params)
  if (method === 'resources/list') return reply(id, { resources: [] })
  if (method === 'prompts/list') return reply(id, { prompts: [] })
  if (method === 'logging/setLevel') return reply(id, {})
  return id === undefined ? null : failure(id, -32601, `Method not found: ${method}`)
}

const isMain = (() => {
  if (typeof process.argv[1] !== 'string' || process.argv[1] === '') return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

if (isMain) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  lines.on('line', line => {
    const text = line.trim()
    if (text === '') return
    let message
    try { message = JSON.parse(text) } catch { return }
    const response = handleMessage(message)
    if (response !== null) process.stdout.write(`${JSON.stringify(response)}\n`)
  })
}
