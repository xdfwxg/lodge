import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// 四类入口共用一张动作 × 状态表。这张清单锁住“每个入口确实问了门”，
// 免得以后新加一条路径时只在入口里补 if。新增入口时把它加进这里。
const root = fileURLToPath(new URL('../../../../', import.meta.url))
const ENTRY_POINTS = [
  ['server/crew/rooms/studio/runtime/runtime.js', 'queueGateOf'],
  ['server/crew/rooms/studio/runtime/result.js', 'roundGateOf'],
  ['server/crew/rooms/studio/runtime/review/verdict.js', 'roundGateOf'],
  ['server/crew/rooms/studio/runtime/planner-turn.js', 'roundGateOf'],
  ['server/crew/rooms/studio/runtime/turns.js', 'roundGateOf'],
  ['server/crew/actions/room/round.js', 'roundGateOf'],
  ['server/crew/rooms/studio/plan/stage-commands.js', 'commandRefusal'],
  ['server/crew/rooms/studio/runtime/apply-plan.js', 'commandRefusal'],
]

test('every lifecycle entry point asks the shared transition table', () => {
  for (const [file, token] of ENTRY_POINTS) {
    const text = readFileSync(join(root, file), 'utf8')
    assert.ok(text.includes(token), `${file} must use ${token}`)
  }
})

test('the queue has no second state table of its own', () => {
  // 队列只看 round-gate 给的 drop/defer；旧的 work-guard 已经收进同一张表。
  const text = readFileSync(join(root, 'server/crew/rooms/studio/runtime/runtime.js'), 'utf8')
  assert.ok(!text.includes('workGateOf'), 'runtime must not keep a private queue gate')
  assert.ok(text.includes('queueGateOf'))
})
