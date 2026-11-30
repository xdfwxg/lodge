import assert from 'node:assert/strict'
import test from 'node:test'
import { executionProfileFor, nativeToolsFor, toolScopeFor, workCopyFor } from './tool-scope.js'

test('every member hides the base agents surface', () => {
  for (const roleKind of ['planner', 'executor', 'verifier', 'participant']) {
    assert.ok(toolScopeFor({ roleKind }).deny.includes('mcp:agents:*'), roleKind)
  }
})

test('tool scope never narrows native tools: claudeAgent cannot run with that selection', () => {
  for (const roleKind of ['planner', 'executor', 'verifier', 'participant']) {
    for (const selector of toolScopeFor({ roleKind }).deny) {
      assert.equal(selector.startsWith('native:'), false, `${roleKind} ${selector}`)
    }
  }
})

test('the executor only keeps submit_work; chat members hide the whole gate', () => {
  const executor = toolScopeFor({ roleKind: 'executor' }).deny
  // 结果要有一个结构性出口：执行官只拿到 submit_work，方案和判定都看不见。
  assert.equal(executor.includes('mcp:lodge_gate:submit_work'), false)
  for (const tool of ['submit_verdict', 'submit_decision', 'submit_plan', 'ask_decision', 'ask_question', 'rewind_stage', 'stop_round', 'resume_round']) {
    assert.ok(executor.includes(`mcp:lodge_gate:${tool}`), tool)
  }
  assert.ok(executor.includes('mcp:ogb:ask_user'))
  assert.deepEqual(toolScopeFor({ roleKind: 'participant' }).deny, ['mcp:agents:*', 'mcp:lodge_gate:*'])
})

test('the planner never sees the verdict tool', () => {
  const deny = toolScopeFor({ roleKind: 'planner' }).deny
  assert.ok(deny.includes('mcp:lodge_gate:submit_verdict'))
  assert.equal(deny.includes('mcp:lodge_gate:submit_decision'), false)
})

test('the verifier only sees the verdict tool', () => {
  const deny = toolScopeFor({ roleKind: 'verifier' }).deny
  for (const tool of ['submit_decision', 'submit_plan', 'adjust_member_model', 'ask_decision', 'ask_question', 'rewind_stage', 'stop_round', 'resume_round']) {
    assert.ok(deny.includes(`mcp:lodge_gate:${tool}`), tool)
  }
  assert.equal(deny.includes('mcp:lodge_gate:submit_verdict'), false)
})

test('native tools follow the member permissions', () => {
  assert.deepEqual(nativeToolsFor({ permissions: { read: true } }), ['read', 'grep', 'find', 'ls'])
  assert.deepEqual(
    nativeToolsFor({ permissions: { read: true, write: true, exec: true } }),
    ['read', 'grep', 'find', 'ls', 'write', 'edit', 'bash'],
  )
  assert.deepEqual(nativeToolsFor({ permissions: { read: false, write: false, exec: false } }), [])
  assert.deepEqual(nativeToolsFor({}), [], 'no declaration means no tools')

  // 工作副本的读写只认权限声明：有写或有执行权才可写，没声明就是不可写。
  assert.equal(workCopyFor({ permissions: { read: true, write: true } }), 'read-write')
  assert.equal(workCopyFor({ permissions: { exec: true } }), 'read-write')
  assert.equal(workCopyFor({ permissions: { read: true } }), 'read-only')
  assert.equal(workCopyFor({}), 'read-only', 'no declaration means a read-only copy')
})

test('every engine that can start in a throwaway HOME gets the strict profile', () => {
  // 严格档是默认：有没有工具都一样——边界只看引擎能不能在一次性 HOME 里起来。
  assert.equal(executionProfileFor('pi'), 'strict')
  assert.equal(executionProfileFor('claude'), 'strict')
  assert.equal(executionProfileFor(''), 'strict')
})

test('codex cannot run in a throwaway HOME, so its members stay on the standard profile', () => {
  assert.equal(executionProfileFor('codex'), 'standard')
  assert.equal(executionProfileFor('pi'), 'strict')
  assert.equal(executionProfileFor('claude'), 'strict')
})
