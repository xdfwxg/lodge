import assert from 'node:assert/strict'
import test from 'node:test'
import { checkEngines, chooseFile, registerEngine } from './system.js'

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

test('接入 goes through the desktop bridge with only what the user chose', async () => {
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
    await registerEngine({ path: '/usr/local/bin/other' })
    assert.deepEqual(calls, [
      { path: '/api/engines/register', body: { id: 'gemini' } },
      { path: '/api/engines/register', body: { path: '/usr/local/bin/other' } },
    ])
    assert.equal(engines[0].id, 'gemini')
  } finally {
    globalThis.lodge = previous
  }
})

test('a program that cannot be driven keeps the reason the base gave', async () => {
  const previous = globalThis.lodge
  globalThis.lodge = {
    request: async () => ({ ok: false, status: 502, body: { error: '这台程序没有给出可用的回应' } }),
  }
  try {
    await assert.rejects(() => registerEngine({ path: '/tmp/x' }), /没有给出可用的回应/)
  } finally {
    globalThis.lodge = previous
  }
})

test('the file picker prefers the desktop bridge', async () => {
  const previous = globalThis.lodge
  globalThis.lodge = { chooseFile: async () => '/opt/agent/bin/tool' }
  try {
    assert.equal(await chooseFile(), '/opt/agent/bin/tool')
  } finally {
    globalThis.lodge = previous
  }
})
