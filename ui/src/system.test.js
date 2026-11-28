import assert from 'node:assert/strict'
import test from 'node:test'
import { checkEngines, installAgentCommand, registerEngine } from './system.js'

test('the desktop bridge carries the check, so the action token stays in the main process', async () => {
  const calls = []
  const previous = globalThis.lodge
  globalThis.lodge = {
    request: async (path, body) => {
      calls.push({ path, body })
      return { ok: true, status: 200, body: { engines: [{ id: 'pi', state: 'available' }] } }
    },
  }
  try {
    const engines = await checkEngines(['pi'])
    assert.deepEqual(calls, [{ path: '/api/engines/check', body: { kinds: ['pi'] } }])
    assert.equal(engines[0].id, 'pi')
  } finally {
    globalThis.lodge = previous
  }
})

test('a refused check says why instead of pretending it ran', async () => {
  const previous = globalThis.lodge
  globalThis.lodge = {
    request: async () => ({ ok: false, status: 403, body: { error: '这个操作只能从 Lodge 窗口发起' } }),
  }
  try {
    await assert.rejects(() => checkEngines(), /只能从 Lodge 窗口发起/)
  } finally {
    globalThis.lodge = previous
  }
})

test('registration goes through the desktop bridge with just the agent id', async () => {
  const calls = []
  const previous = globalThis.lodge
  globalThis.lodge = {
    request: async (path, body) => {
      calls.push({ path, body })
      return { ok: true, status: 200, body: { engines: [{ id: 'gemini', state: 'available' }] } }
    },
  }
  try {
    const engines = await registerEngine({ id: 'gemini' })
    assert.deepEqual(calls, [{ path: '/api/engines/register', body: { id: 'gemini' } }])
    assert.equal(engines[0].id, 'gemini')
  } finally {
    globalThis.lodge = previous
  }
})

test('a refused registration keeps the base reason', async () => {
  const previous = globalThis.lodge
  globalThis.lodge = {
    request: async () => ({ ok: false, status: 200, body: { error: '这台程序没有给出可用的回应' } }),
  }
  try {
    await assert.rejects(() => registerEngine({ id: 'x' }), /没有给出可用的回应/)
  } finally {
    globalThis.lodge = previous
  }
})

test('running the install goes through the desktop shell with the agent id', async () => {
  const calls = []
  const previous = globalThis.lodge
  globalThis.lodge = { installAgent: async id => { calls.push(id); return { ok: true } } }
  try {
    assert.deepEqual(await installAgentCommand('gemini'), { ok: true })
    assert.deepEqual(calls, ['gemini'])
  } finally {
    globalThis.lodge = previous
  }
})

test('cancelling or refusing an install keeps the reason', async () => {
  const previous = globalThis.lodge
  globalThis.lodge = { installAgent: async () => ({ ok: false, cancelled: true }) }
  try {
    assert.deepEqual(await installAgentCommand('gemini'), { ok: false, cancelled: true })
    globalThis.lodge = { installAgent: async () => ({ ok: false, error: '这台 Agent 没有可靠的安装命令' }) }
    await assert.rejects(() => installAgentCommand('cursor-agent'), /没有可靠的安装命令/)
    globalThis.lodge = {}
    await assert.rejects(() => installAgentCommand('gemini'), /桌面版/)
  } finally {
    globalThis.lodge = previous
  }
})
