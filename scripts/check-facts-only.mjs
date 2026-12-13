// 事实门禁：新的派发不能绕过“事实 + 队列”，直接调 sendToMember / handoffTrigger / startStage。
// 已有的执行器（stage/review/handoff/live）和测试替身 fallback 在 ALLOWED 里逐一登记；
// 加一条新路径要么走 queueStudioEffect，要么在这里写明理由，不能悄悄绕过。
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const DISPATCH = /\b(sendToMember|handoffTrigger)\s*\(|\.startStage\s*\(|\.requestReview\s*\(/g

// 文件 → 为什么允许直接派发。没有登记的命中就是失败。
export const ALLOWED = Object.freeze({
  'server/crew/rooms/live/live.js': '基座投递与房间循环的执行层',
  'server/crew/rooms/chat/scheduler.js': '聊天室轮次的调度执行',
  'server/crew/rooms/studio/runtime/runtime.js': '工作室执行器：sendMember / startStage / handleWork 接线',
  'server/crew/rooms/studio/runtime/stage.js': 'studio.dispatch 效果的实际执行器',
  'server/crew/rooms/studio/runtime/review/request/dispatch.js': 'studio.review 的实际派发器',
  'server/crew/rooms/studio/runtime/review/request/round.js': '补交催问的投递；接回同一拍',
  'server/crew/rooms/studio/runtime/review/outcomes/standard-edit.js': '复核分路：测试改动交给规划师',
  'server/crew/rooms/studio/runtime/review/outcomes/uncertain.js': '复核分路：判不了的条款交给规划师补验收方式',
  'server/crew/rooms/studio/runtime/review/outcomes/pass.js': '复核分路：通过后推进阶段或交给规划师收尾',
  'server/crew/rooms/studio/runtime/review/outcomes/contract.js': '复核分路：契约缺口/矛盾交给规划师',
  'server/crew/rooms/studio/runtime/review/outcomes/rework.js': '复核分路：退回执行官；queueWork 不可用时的测试替身 fallback',
  'server/crew/rooms/studio/runtime/review/outcomes/planner-decides.js': '复核分路：退回决定交给规划师',
  'server/crew/rooms/studio/runtime/review.js': '复核协调器的接线',
  'server/crew/rooms/studio/runtime/resume.js': '恢复时重发同一条交接，不新开一拍',
  'server/crew/rooms/studio/runtime/planner-turn.js': '规划师旁白/催问的投递',
  'server/crew/rooms/studio/runtime/planner-routing.js': '规划师退回决定的投递',
  'server/crew/rooms/studio/runtime/decision-default.js': '决策卡到期按推荐项继续，把选择交给规划师；接回同一拍，不新开一拍',
  'server/crew/rooms/studio/runtime/apply-plan.js': 'queueStudioEffect 的测试替身 fallback',
  'server/crew/rooms/studio/runtime/start.js': '启动对齐的回执投递',
  'server/crew/rooms/studio/runtime/turn-capture-effects.js': '回合停止/补交提醒的投递；一次性的系统提醒，不新开一拍',
  'server/crew/rooms/studio/runtime/service-stages.js': '阶段动作的现有投递',
  'server/crew/rooms/studio/delivery/handoff.js': '交接账本 + 投递原语',
  'server/crew/rooms/studio/delivery/integration.js': '并行合并后的集成投递',
  'server/crew/actions/room/round.js': 'approve-contract 的 queueStudioEffect 测试替身 fallback',
  'server/crew/actions/room/run.js': '运行动作的现有投递',
  'server/crew/service.js': '组合根的对齐投递',
  'server/crew/rooms/studio/runtime/turns.js': '回合协调器的接线',
})

export const directDispatchHits = text => [...String(text).matchAll(DISPATCH)].map(match => match[0])

const walk = dir => readdirSync(dir, { recursive: true })
  .filter(file => file.endsWith('.js') && !file.endsWith('.test.js'))
  .map(file => join(dir, file))

export const scan = ({ rootDir = root } = {}) => {
  const failures = []
  const allowed = []
  for (const file of walk(join(rootDir, 'server', 'crew'))) {
    const rel = relative(rootDir, file)
    const hits = directDispatchHits(readFileSync(file, 'utf8'))
    if (hits.length === 0) continue
    if (Object.prototype.hasOwnProperty.call(ALLOWED, rel)) {
      allowed.push({ file: rel, hits })
    } else {
      failures.push({ file: rel, hits })
    }
  }
  return { failures, allowed }
}

// 结构断言：队列接线不能被悄悄删掉。
export const wiringFailures = ({ rootDir = root } = {}) => {
  const read = rel => readFileSync(join(rootDir, rel), 'utf8')
  const failures = []
  const assertHas = (rel, needle, why) => {
    if (!read(rel).includes(needle)) failures.push(`${rel} 缺少 ${needle}（${why}）`)
  }
  assertHas('server/crew/rooms/studio/runtime/apply-plan.js', 'queueStudioEffect(', '自动开工必须走 outbox')
  assertHas('server/crew/actions/room/round.js', 'queueStudioEffect(', '人批准合同后的第一步必须走 outbox')
  assertHas('server/crew/rooms/studio/runtime/review/outcomes/rework.js', 'queueWork', '返工必须走持久队列')
  assertHas('server/crew/rooms/studio/runtime/runtime.js', 'handleWork', '工作室必须处理 studio.* 效果')
  return failures
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { failures } = scan()
  const wiring = wiringFailures()
  if (failures.length > 0) {
    for (const item of failures) {
      console.error(`FAIL ${item.file}: 直接派发 ${item.hits.join('、')}；走 queueStudioEffect，或在 scripts/check-facts-only.mjs 的 ALLOWED 里写明理由`)
    }
  }
  for (const item of wiring) console.error(`FAIL ${item}`)
  if (failures.length > 0 || wiring.length > 0) process.exit(1)
  console.log(`facts-only: ${Object.keys(ALLOWED).length} 个执行器登记；队列接线完整`)
}
