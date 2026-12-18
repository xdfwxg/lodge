import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const dir = dirname(fileURLToPath(import.meta.url))
const script = join(dir, 'mcp-server.mjs')

const startEnv = seatDir => spawn(process.execPath, [script], {
  env: { ...process.env, WEREWOLF_SEAT_DIR: seatDir },
  stdio: ['pipe', 'pipe', 'pipe'],
})

const rpcClient = child => {
  const pending = new Map()
  let buffer = ''
  let nextId = 1
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    buffer += chunk
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line === '') continue
      const message = JSON.parse(line)
      const waiter = pending.get(String(message.id))
      if (waiter !== undefined) {
        pending.delete(String(message.id))
        waiter(message)
      }
    }
  })
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++
    const timer = setTimeout(() => {
      pending.delete(String(id))
      reject(new Error(`timeout: ${method}`))
    }, 5_000)
    pending.set(String(id), message => {
      clearTimeout(timer)
      resolve(message)
    })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  return {
    request,
    notify: method => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`),
  }
}

test('the referee MCP only exposes tools allowed this turn and records valid actions', async () => {
  const seatDir = mkdtempSync(join(tmpdir(), 'werewolf-mcp-'))
  mkdirSync(join(seatDir, '.werewolf'), { recursive: true })
  const turnFile = join(seatDir, '.werewolf', 'turn.json')
  const actionsFile = join(seatDir, '.werewolf', 'actions.jsonl')
  writeFileSync(turnFile, JSON.stringify({
    turnId: 'turn-1',
    seat: 2,
    phase: 'night_wolves',
    required: 'wolf_night',
    tools: ['wolf_observe', 'wolf_night'],
    allowed: { wolf_night: { actions: ['kill'], targets: [1, 4] } },
    view: { day: 1, phase: 'night_wolves', you: { seat: 2, role: 'wolf', roleName: '狼人' }, players: [{ seat: 1, alive: true }] },
  }))
  const child = startEnv(seatDir)
  const rpc = rpcClient(child)
  try {
    const init = await rpc.request('initialize', { protocolVersion: '2025-06-18' })
    assert.equal(init.result.serverInfo.name, 'werewolf-referee')
    rpc.notify('notifications/initialized')
    const listed = await rpc.request('tools/list', {})
    assert.deepEqual(listed.result.tools.map(tool => tool.name), ['wolf_observe', 'wolf_night'])
    const observed = await rpc.request('tools/call', { name: 'wolf_observe', arguments: {} })
    assert.equal(observed.result.isError, false)
    const view = JSON.parse(observed.result.content[0].text)
    assert.equal(view.you.role, 'wolf')
    assert.equal(view.turn.required, 'wolf_night')

    const badTarget = await rpc.request('tools/call', { name: 'wolf_night', arguments: { action: 'kill', target: 2 } })
    assert.equal(badTarget.result.isError, true)
    assert.match(badTarget.result.content[0].text, /目标/)

    const kill = await rpc.request('tools/call', { name: 'wolf_night', arguments: { action: 'kill', target: 4 } })
    assert.equal(kill.result.isError, false)
    const again = await rpc.request('tools/call', { name: 'wolf_night', arguments: { action: 'kill', target: 1 } })
    assert.equal(again.result.isError, true)
    assert.match(again.result.content[0].text, /已经提交过/)

    const lines = readFileSync(actionsFile, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.equal(lines.length, 1)
    assert.deepEqual({ turnId: lines[0].turnId, seat: lines[0].seat, type: lines[0].type, action: lines[0].action, target: lines[0].target }, {
      turnId: 'turn-1', seat: 2, type: 'wolf_night', action: 'kill', target: 4,
    })
  } finally {
    child.kill('SIGKILL')
    rmSync(seatDir, { recursive: true, force: true })
  }
})

test('the referee MCP refuses a tool not allowed this turn and validates votes', async () => {
  const seatDir = mkdtempSync(join(tmpdir(), 'werewolf-mcp-vote-'))
  mkdirSync(join(seatDir, '.werewolf'), { recursive: true })
  writeFileSync(join(seatDir, '.werewolf', 'turn.json'), JSON.stringify({
    turnId: 'turn-vote',
    seat: 3,
    phase: 'day_vote',
    required: 'wolf_vote',
    tools: ['wolf_observe', 'wolf_vote'],
    allowed: { wolf_vote: { targets: [1, 2] } },
    view: { day: 1, phase: 'day_vote', you: { seat: 3, role: 'villager' } },
  }))
  const child = startEnv(seatDir)
  const rpc = rpcClient(child)
  try {
    await rpc.request('initialize', { protocolVersion: '2025-06-18' })
    const wrongTool = await rpc.request('tools/call', { name: 'wolf_speak', arguments: { text: 'hi' } })
    assert.equal(wrongTool.result.isError, true)
    const selfVote = await rpc.request('tools/call', { name: 'wolf_vote', arguments: { target: 3 } })
    assert.equal(selfVote.result.isError, true)
    const vote = await rpc.request('tools/call', { name: 'wolf_vote', arguments: { target: 2 } })
    assert.equal(vote.result.isError, false)
    appendFileSync(join(seatDir, '.werewolf', 'actions.jsonl'), `${JSON.stringify({ turnId: 'turn-vote', seat: 3, type: 'wolf_vote', target: 2 })}\n`)
    const actions = readFileSync(join(seatDir, '.werewolf', 'actions.jsonl'), 'utf8').trim().split('\n')
    assert.equal(actions.length, 2)
  } finally {
    child.kill('SIGKILL')
    rmSync(seatDir, { recursive: true, force: true })
  }
})
