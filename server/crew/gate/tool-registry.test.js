import assert from 'node:assert/strict'
import test from 'node:test'
import { GATE_TOOLS } from './mcp-server.js'
import { TOOL_RUNNERS } from './tool-registry.js'

test('every advertised gate tool has one executor and nothing else', () => {
  assert.deepEqual(
    [...TOOL_RUNNERS.keys()].sort(),
    GATE_TOOLS.map(tool => tool.name).sort(),
  )
})

test('only the action tools require a reason', () => {
  assert.deepEqual(
    [...TOOL_RUNNERS]
      .filter(([, tool]) => tool.needsReason === true)
      .map(([name]) => name)
      .sort(),
    ['ask_decision', 'rewind_stage', 'stop_round', 'submit_decision', 'submit_verdict'],
  )
})
