// 门禁工具的两张表必须是一份事实：服务器的 schema 列表和角色放行名单一旦漂移，
// 就会出现“工具在列表里、成员却调不动”或“放行了但服务器不认”的房间级事故。
import assert from 'node:assert/strict'
import test from 'node:test'
import { GATE_TOOLS as SCHEMAS } from './mcp-server.js'
import { GATE_TOOLS as NAMES, gateToolAllowed } from '../tool-scope.js'

test('the gate schemas and the role allowlist are one list', () => {
  assert.deepEqual(SCHEMAS.map(tool => tool.name).sort(), [...NAMES].sort())
})

test('every gate tool is allowed for at least one working role', () => {
  for (const name of NAMES) {
    const allowed = ['planner', 'executor', 'verifier'].some(roleKind => gateToolAllowed({ roleKind }, name))
    assert.equal(allowed, true, name)
  }
})
