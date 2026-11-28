import assert from 'node:assert/strict'
import test from 'node:test'
import { checkEngines, registerEngine } from './system.js'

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
