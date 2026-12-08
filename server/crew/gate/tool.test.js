import test from 'node:test'
import assert from 'node:assert/strict'
import { ensureGateServer, roomToolsFor, setGatePlatformEnv } from './tool.js'

test('the gate server is registered once and only planners and verifiers load it', async () => {
  const servers = []
  const created = []
  const engine = {
    mcp: {
      list: async () => ({ servers }),
      create: async payload => {
        created.push(payload)
        servers.push({
          name: payload.name,
          command: payload.command,
          args: payload.args,
          enabled: true,
        })
        return { ok: true }
      },
      update: async () => ({ ok: true }),
      patch: async () => ({ ok: true }),
    },
  }
  assert.equal(await ensureGateServer(engine), true)
  assert.equal(created.length, 1)
  assert.equal(created[0].name, 'lodge_gate')
  assert.equal(created[0].enabled, true)
  // 服务器脚本在产品目录里：读根要一起声明，严格档才放行，否则工具一调就错。
  assert.equal(Array.isArray(created[0].readRoots), true)
  assert.equal(created[0].readRoots.length, 1)
  assert.equal(created[0].readRoots[0].endsWith('/'), true)
  // 入参随回合回执走，不再需要写 spool 目录。
  assert.equal(created[0].writeRoots, undefined)
  assert.equal(await ensureGateServer(engine), true)
  assert.equal(created.length, 1)

  assert.deepEqual(roomToolsFor({ role: 'lead' }), ['lodge_gate'])
  assert.deepEqual(roomToolsFor({ role: 'verifier' }), ['lodge_gate'])
  assert.deepEqual(roomToolsFor({ role: 'worker' }), [])
})

test('the platform base URL travels in the gate process environment, not the member file', async () => {
  const created = []
  const engine = {
    mcp: {
      list: async () => ({ servers: [] }),
      create: async payload => {
        created.push(payload)
        return { ok: true }
      },
      update: async () => ({ ok: true }),
      patch: async () => ({ ok: true }),
    },
  }
  setGatePlatformEnv({ LODGE_BASE_URL: 'http://127.0.0.1:8799' })
  try {
    assert.equal(await ensureGateServer(engine), true)
    assert.deepEqual(created[0].env, { LODGE_BASE_URL: 'http://127.0.0.1:8799' })
  } finally {
    setGatePlatformEnv({})
  }
})
