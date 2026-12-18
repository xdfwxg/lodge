import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createArenaRunner, werewolfLease } from './runner.js'

const makeFakeEngine = ({ engineIds = ['claude', 'codex', 'pi'], inactiveSeats = () => false } = {}) => {
  let seq = 0
  const bots = new Map()
  const groups = new Map()
  const servers = new Map()
  const histories = new Map()
  const sent = []
  const engine = {
    bots,
    groups,
    servers,
    histories,
    sent,
    async instances() {
      return engineIds.map((id, at) => ({
        id,
        engine: id,
        name: id === 'claude' ? 'Claude Code' : id === 'codex' ? 'Codex CLI' : 'Pi',
        available: true,
        state: 'available',
        version: `1.${at}`,
      }))
    },
    async probe() { return engine.instances() },
    mcp: {
      async list() { return [...servers.values()] },
      async create(config) { servers.set(config.name, { ...config, enabled: true }); return { servers: [{ name: config.name, enabled: true }] } },
      async update(name, config) { servers.set(name, { ...config, enabled: true }) },
      async patch(name, patch) { servers.set(name, { ...(servers.get(name) ?? {}), ...patch }) },
      async remove(name) { servers.delete(name) },
    },
    async createMemberBot({ name, engine: engineId, cwd, soul, lease }) {
      seq += 1
      const id = `bot-${seq}`
      const bot = { id, name, engine: engineId, cwd, soul, lease }
      bots.set(id, bot)
      return { id, name, engine: engineId }
    },
    async createRoom({ name, members, leadId, cwd }) {
      seq += 1
      const id = `group-${seq}`
      const sessionRef = `thread-${seq}`
      const group = { id, name, members, leadId, cwd, sessionRef }
      groups.set(id, group)
      histories.set(sessionRef, [])
      return { id, sessionRef }
    },
    async history(sessionRef) {
      return { messages: [...(histories.get(sessionRef) ?? [])] }
    },
    async sendTurn({ roomId, text, sendId }) {
      const group = groups.get(roomId)
      const bot = bots.get(group.leadId)
      sent.push({ roomId, text, sendId, seat: bot.name })
      const turnFile = join(bot.cwd, '.werewolf', 'turn.json')
      if (existsSync(turnFile) && !inactiveSeats(Number(bot.name.replace(/\D/g, '')) - 1)) {
        const turn = JSON.parse(readFileSync(turnFile, 'utf8'))
        let action = null
        const night = turn.allowed?.wolf_night
        if (night) {
          if (night.actions.includes('kill')) action = { type: 'wolf_night', action: 'kill', target: night.targets[0] }
          else if (night.actions.includes('check')) action = { type: 'wolf_night', action: 'check', target: night.targets[0] }
          else action = { type: 'wolf_night', action: night.actions.includes('pass') ? 'pass' : night.actions[0] }
        } else if (turn.tools.includes('wolf_speak')) {
          action = { type: 'wolf_speak', text: `我是 ${turn.seat} 号位，我怀疑别人。` }
        } else if (turn.tools.includes('wolf_vote')) {
          action = { type: 'wolf_vote', target: turn.allowed.wolf_vote.targets[0] }
        }
        if (action !== null) {
          appendFileSync(join(bot.cwd, '.werewolf', 'actions.jsonl'), `${JSON.stringify({ turnId: turn.turnId, seat: turn.seat, ...action })}\n`)
        }
      }
      histories.get(group.sessionRef).push({
        kind: 'turn',
        turn: { turnId: `turn-${seq}`, model: 'fake-model', durationMs: 40, usage: { input: 12, output: 8 } },
      })
      return { accepted: true, messageId: `m-${seq}` }
    },
    async interruptBot() {},
    async deleteMemberBot(id) { bots.delete(id) },
    async deleteRoom(id) { groups.delete(id) },
  }
  return engine
}

test('werewolf lease gives only the game MCP server and no native tools', () => {
  const lease = werewolfLease({ serverName: 'werewolf_test_1' })
  assert.deepEqual(lease.tools.native, [])
  assert.deepEqual(lease.mcp.servers, ['werewolf_test_1'])
  assert.deepEqual(lease.mcp.auto, ['werewolf_test_1'])
  assert.equal(lease.closure.mode, 'none')
  assert.equal(lease.approval, 'auto')
  assert.equal(lease.network, 'proxy')
  assert.deepEqual(lease.sites, [])
})

test('a full fake-engine match runs to a winner, persists and cleans up', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'werewolf-data-'))
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'werewolf-work-'))
  const engine = makeFakeEngine()
  const runner = createArenaRunner({ engine, dataDir, workspaceRoot, pollMs: 5, turnTimeoutMs: 500, log: () => {} })
  try {
    const started = await runner.startMatch()
    assert.equal(started.status, 'running')
    assert.equal(botsCount(engine), 6)
    assert.equal(engine.servers.size, 6)
    await runner.whenIdle()
    const state = await runner.state({ god: true })
    assert.equal(state.matches.length, 1)
    const record = runner.archive[0]
    assert.equal(record.status, 'ended')
    assert.ok(['wolves', 'villagers'].includes(record.winner))
    assert.ok(record.events.some(event => event.type === 'winner'))
    assert.ok(record.events.some(event => event.type === 'speech'))
    assert.ok(record.events.some(event => event.type === 'exile'))
    assert.ok(record.usage.some(entry => entry.input > 0 && entry.output > 0))
    assert.equal(botsCount(engine), 0, 'bots cleaned up')
    assert.equal(engine.groups.size, 0, 'groups cleaned up')
    assert.equal(engine.servers.size, 0, 'mcp servers cleaned up')
    assert.equal(existsSync(join(dataDir, 'matches.json')), true)
    assert.ok(state.scoreboard.length >= 3)
    const saved = JSON.parse(readFileSync(join(dataDir, 'matches.json'), 'utf8'))
    assert.equal(saved[0].status, 'ended')
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(workspaceRoot, { recursive: true, force: true })
  }
})

test('a seat that never acts is nudged then completed by deterministic fallback', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'werewolf-fallback-data-'))
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'werewolf-fallback-work-'))
  const engine = makeFakeEngine({ inactiveSeats: seat => seat === 2 })
  const runner = createArenaRunner({ engine, dataDir, workspaceRoot, pollMs: 5, turnTimeoutMs: 500, log: () => {} })
  try {
    await runner.startMatch()
    await runner.whenIdle()
    const record = runner.archive[0]
    assert.equal(record.status, 'ended')
    assert.ok(record.diagnostics[2].fallbacks > 0)
    assert.ok(record.events.some(event => event.type === 'turn.fallback'))
    assert.ok(record.events.some(event => event.type === 'silent'))
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(workspaceRoot, { recursive: true, force: true })
  }
})

test('a running snapshot hides roles and private night actions until revealed', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'werewolf-snap-data-'))
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'werewolf-snap-work-'))
  const engine = makeFakeEngine()
  const runner = createArenaRunner({ engine, dataDir, workspaceRoot, pollMs: 5, turnTimeoutMs: 500, log: () => {} })
  try {
    const record = {
      id: 'w-test',
      status: 'running',
      day: 1,
      phase: 'night_wolves',
      winner: null,
      seed: 101,
      index: 0,
      createdAt: 'now',
      enginesBySeat: ['claude', 'codex', 'pi', 'claude', 'codex', 'pi'],
      engineNames: { claude: 'Claude Code', codex: 'Codex CLI', pi: 'Pi' },
      roles: ['villager', 'villager', 'wolf', 'seer', 'witch', 'wolf'],
      seats: [0, 1, 2, 3, 4, 5].map(seat => ({ seat, alive: true })),
      events: [
        { seq: 1, at: 1, type: 'speech', public: true, payload: { day: 1, seat: 2, text: 'hi' } },
        { seq: 2, at: 2, type: 'night.action', public: false, payload: { day: 1, seat: 2, role: 'wolf', action: 'kill', target: 0 } },
        { seq: 3, at: 3, type: 'death', public: true, payload: { day: 1, seats: [0] } },
      ],
    }
    const publicView = runner.snapshotOf(record, { god: false })
    assert.equal(publicView.seats.every(seat => seat.role === null && seat.engine === null), true)
    const types = publicView.events.map(event => event.type)
    assert.deepEqual(types, ['speech', 'death'], 'private night action hidden')
    assert.equal(publicView.events[0].payload.seat, 3)
    assert.equal(publicView.events[1].payload.seats[0], 1)
    const godView = runner.snapshotOf(record, { god: true })
    assert.equal(godView.seats[2].role, 'wolf')
    assert.equal(godView.events.find(event => event.type === 'night.action').payload.seat, 3)
    assert.equal(godView.events.find(event => event.type === 'night.action').payload.target, 1)
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(workspaceRoot, { recursive: true, force: true })
  }
})

const botsCount = engine => engine.bots.size
