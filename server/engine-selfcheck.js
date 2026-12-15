// 引擎沙箱自检：在真实沙箱、真实出口代理下，用这台引擎跑一个最小回合。
// 它回答的不是“这台引擎聪明不聪明”，而是“在这台机器、这份边界里起不起得来”。
// 结果不单独存表：跑通的回合会由基座记进引擎事实（lastTurn），下一个需要的人直接看到。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TURN_BUDGET } from '../shared/turn-budget.js'

// 自检在开会/换身体的请求路径上跑，必须短：起得来的引擎几秒就完成，起不来就尽早说。
const TIMEOUT_MS = 12_000
const FAILURE_TTL_MS = 5 * 60_000

// 进程内缓存失败：同一次运行里不要为同一个坏引擎反复付 30 秒；五分钟后允许重试。
const failures = new Map()

const cacheKeyOf = instance => `${instance?.id ?? ''}:${instance?.version ?? ''}:${instance?.binary ?? ''}`

const minimalLease = instance => ({
  closure: { mode: 'none' },
  tools: { native: [], deny: [], contract: [] },
  work: { copy: 'read-only' },
  mcp: { servers: [], auto: [] },
  approval: 'auto',
  budget: { ...TURN_BUDGET, toolCalls: 2, maxMs: TIMEOUT_MS },
  // 不写 profile：基座按平台默认档（macOS 严格档，Windows 标准档），和真实回合同一份规则。
  limits: { fileBytes: TURN_BUDGET.fileBytes, processes: TURN_BUDGET.processes },
  network: 'proxy',
  // 引擎启动自己的控制面（codex 的 chatgpt.com）要在清单里，否则自检和真房一样起不来。
  sites: Array.isArray(instance?.capabilities?.controlHosts) ? instance.capabilities.controlHosts : [],
  denials: true,
})

const reasonOf = error => String(error?.message ?? error ?? '').trim().slice(0, 200) || '自检没有通过'

const waitForTerminal = async ({ engine, sessionRef, deadline }) => {
  while (Date.now() < deadline) {
    let messages = []
    try {
      messages = (await engine.history(sessionRef)).messages ?? []
    } catch {}
    const terminal = [...messages].reverse().find(message => message?.kind === 'turn' && message.turn?.stopReason)
    if (terminal !== undefined) return terminal.turn
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  return null
}

// 一台引擎的自检。调用方只在“真的要用这台引擎”时调用。
export const runSandboxSelfCheck = async ({ engine, instance, timeoutMs = TIMEOUT_MS }) => {
  if (instance?.lastTurn?.outcome === 'completed') {
    return { status: 'passed', cached: true, reason: '' }
  }
  const key = cacheKeyOf(instance)
  const remembered = failures.get(key)
  if (remembered !== undefined && Date.now() - remembered.at < FAILURE_TTL_MS) {
    return { status: 'failed', cached: true, reason: remembered.reason }
  }
  if (
    typeof engine?.createMemberBot !== 'function' ||
    typeof engine?.createRoom !== 'function' ||
    typeof engine?.sendTurn !== 'function' ||
    typeof engine?.history !== 'function'
  ) {
    return { status: 'unknown', cached: false, reason: '这台基座没有自检入口' }
  }
  const started = Date.now()
  const workDir = mkdtempSync(join(tmpdir(), 'lodge-selfcheck-'))
  let bot = null
  let room = null
  try {
    bot = await engine.createMemberBot({
      name: `自检 · ${instance?.name ?? instance?.id ?? '引擎'}`,
      cwd: workDir,
      lease: minimalLease(instance),
      engine: instance.id,
    })
    room = await engine.createRoom({
      name: `引擎自检 · ${instance?.name ?? instance.id}`,
      goal: '引擎沙箱自检',
      bulletin: 'Reply with exactly: OK',
      members: [bot.id],
      cwd: workDir,
      leadId: bot.id,
      followMentions: false,
    })
    await engine.sendTurn({ roomId: room.id, text: 'Reply with exactly: OK' })
    const turn = await waitForTerminal({ engine, sessionRef: room.sessionRef, deadline: started + timeoutMs })
    if (turn === null) {
      const reason = `运行 ${Math.round((Date.now() - started) / 1000)} 秒没有结束`
      failures.set(key, { at: Date.now(), reason })
      return { status: 'failed', cached: false, reason, durationMs: Date.now() - started }
    }
    if (turn.stopReason !== 'completed') {
      const reason = String(turn.reply ?? '').trim().slice(0, 200) || `回合以 ${turn.stopReason} 结束`
      failures.set(key, { at: Date.now(), reason })
      return { status: 'failed', cached: false, reason, durationMs: Date.now() - started }
    }
    failures.delete(key)
    return { status: 'passed', cached: false, reason: '', durationMs: Date.now() - started }
  } catch (error) {
    const reason = reasonOf(error)
    failures.set(key, { at: Date.now(), reason })
    return { status: 'failed', cached: false, reason, durationMs: Date.now() - started }
  } finally {
    if (room !== null) {
      try { await engine.deleteRoom?.(room.id) } catch {}
    }
    if (bot !== null) {
      try { await engine.deleteMemberBot?.(bot.id) } catch {}
    }
    rmSync(workDir, { recursive: true, force: true })
  }
}
