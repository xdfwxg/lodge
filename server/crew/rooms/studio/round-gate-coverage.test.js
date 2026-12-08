import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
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
  ['server/crew/rooms/studio/runtime/planner-decision.js', 'roundGateOf'],
  ['server/crew/rooms/studio/runtime/planner-turn.js', 'roundGateOf'],
  ['server/crew/rooms/studio/runtime/turns.js', 'roundGateOf'],
  ['server/crew/rooms/studio/runtime/resume.js', 'roundGateOf'],
  ['server/crew/rooms/studio/runtime/start.js', 'roundGateOf'],
  ['server/crew/rooms/studio/runtime/service-stages.js', 'roundGateOf'],
  ['server/crew/actions/room/round.js', 'roundGateOf'],
  ['server/crew/actions/room/run.js', 'roundGateOf'],
  ['server/crew/actions/room/admin.js', 'roundGateOf'],
  ['server/crew/rooms/studio/plan/stage-commands.js', 'roundGateOf'],
  ['server/crew/rooms/studio/plan/review-request-decision.js', 'roundGateOf'],
  ['server/crew/rooms/studio/runtime/apply-plan.js', 'roundGateOf'],
]

test('every gated entry point asks the shared transition table', () => {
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

test('only round-gate talks to the command table directly', () => {
  // 入口可以问 roundGateOf；直接 import commandRefusal 会绕开动作名映射和入口清单。
  const files = readdirSync(join(root, 'server/crew'), { recursive: true })
    .filter(file => file.endsWith('.js') && !file.endsWith('.test.js') && !file.endsWith('round-gate.js'))
  const offenders = files.filter(file => (
    readFileSync(join(root, 'server/crew', file), 'utf8').includes('commandRefusal(')
  ))
  assert.deepEqual(offenders, [])
})

test('the sandbox gate tool stays shape-only; state is checked at capture', () => {
  // MCP server 在成员沙箱里，只有 .crew/gate-context.json；把房间状态塞进去只会拿到过期值。
  // 阶段/轮次状态在回合采集时由 result.js / verdict.js / apply-plan.js 判。
  const text = readFileSync(join(root, 'server/crew/gate/mcp-server.js'), 'utf8')
  assert.ok(!text.includes('roundGateOf'), 'gate tool must not hold room state')
  assert.ok(!text.includes('commandRefusal'), 'gate tool must not keep a second state table')
})

test('the inline queue path uses the one queue helper', () => {
  // 内联入队不再自己写 appendFacts/claimWork/门；和外部入口共用 queueStudioEffect。
  const text = readFileSync(join(root, 'server/crew/rooms/studio/runtime/runtime.js'), 'utf8')
  const start = text.indexOf('queueWork: async')
  const end = text.indexOf('expireCards:')
  assert.ok(start >= 0 && end > start)
  const inline = text.slice(start, end)
  assert.ok(inline.includes('queueStudioEffect'), 'inline queueWork must use queueStudioEffect')
  assert.ok(!inline.includes('appendFacts'), 'inline queueWork must not enqueue by itself')
  assert.ok(!inline.includes('claimWork'), 'inline queueWork must not claim by itself')
})

test('the queue executor asks the gate before running a command', () => {
  const text = readFileSync(join(root, 'server/crew/rooms/studio/runtime/runtime.js'), 'utf8')
  const start = text.indexOf('const handleWorkFor')
  const end = text.indexOf('return {', start)
  assert.ok(start >= 0 && end > start)
  const executor = text.slice(start, end)
  assert.ok(executor.includes('queueGateOf'), 'handleWorkFor must ask queueGateOf')
  assert.ok(
    executor.indexOf('queueGateOf') < executor.indexOf('runDispatch('),
    'handleWorkFor must ask the gate before running the dispatch',
  )
})

test('the entry point list matches every actual gate caller', () => {
  // 手工清单会漏：真正的判据是代码里所有 roundGateOf/queueGateOf 的调用点。
  const actual = readdirSync(join(root, 'server/crew'), { recursive: true })
    .filter(file => file.endsWith('.js') && !file.endsWith('.test.js') && !file.endsWith('round-gate.js'))
    .filter(file => /roundGateOf\(|queueGateOf\(/.test(readFileSync(join(root, 'server/crew', file), 'utf8')))
    .map(file => `server/crew/${file}`)
    .sort()
  assert.deepEqual(actual, ENTRY_POINTS.map(([file]) => file).sort())
})

test('production dispatch has one port: live stage calls stay inside test fallbacks', () => {
  // 生产入口只写 studio.dispatch 命令；直接叫 live 只留给没有队列的测试替身。
  // 新加一条直接调用会在下一次门禁里暴露，不用再靠人记得。
  const files = readdirSync(join(root, 'server/crew'), { recursive: true })
    .filter(file => file.endsWith('.js') && !file.endsWith('.test.js'))
  const offenders = []
  for (const file of files) {
    const path = join(root, 'server/crew', file)
    const lines = readFileSync(path, 'utf8').split('\n')
    for (const [at, line] of lines.entries()) {
      if (!/live\.(?:startStage|reworkStage|retryMember)\(/.test(line)) continue
      // apply-plan 的 fallback 是多行闭包，单独放行；其余必须在 fallback: 这一行。
      if (file === 'rooms/studio/runtime/apply-plan.js') continue
      if (line.includes('fallback:')) continue
      offenders.push(`${file}:${at + 1}`)
    }
  }
  assert.deepEqual(offenders, [])
})

test('dispatch commands carry their source; no caller-side noteFrom is left', () => {
  const files = readdirSync(join(root, 'server/crew'), { recursive: true })
    .filter(file => file.endsWith('.js') && !file.endsWith('.test.js'))
  const offenders = files.filter(file => (
    readFileSync(join(root, 'server/crew', file), 'utf8').includes('noteFrom')
  ))
  assert.deepEqual(offenders, [])
})
