// 花钱入口门禁：能叫醒一个模型的地方只有这几处，每一处都要写清额度在哪拦。
// 新增一个 live.send / sendToMember 调用却没有登记，这里直接红——约定靠检查，不靠自觉。
// 登记不是重复实现：判断只有一份（rounds/budget.js 的 pauseForBudget），这里只认“谁在花钱”和“哪一步拦的”。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

// 会叫醒模型的两类写法：房间运行时端口（live.*）和被逐个传下去的 sendToMember。
const SPEND_POINT = /\blive\.(send|sendToMember|startChat|continueChat|startStage|reworkStage|retryMember|requestReview|resume|hostIntent)\s*\(|(?<![\w.])sendToMember\s*\(/

// boundary：开新活的地方，额度必须在它前面拦。gate 指向真正做判断的文件，那个文件里必须有 pauseForBudget。
const SPEND = new Map([
  ['server/crew/actions/room/round.js', { boundary: true, gate: 'server/crew/actions/room/round.js', reason: '用户发消息、拍板' }],
  ['server/crew/rooms/chat/service.js', { boundary: true, gate: 'server/crew/rooms/chat/service.js', reason: '聊天室开下一轮、恢复' }],
  ['server/crew/rooms/studio/runtime/start.js', { boundary: true, gate: 'server/crew/rooms/studio/runtime/stage.js', reason: '开阶段' }],
  ['server/crew/rooms/studio/runtime/service-stages.js', { boundary: true, gate: 'server/crew/rooms/studio/runtime/stage.js', reason: '开下一阶段、重试、重做' }],
  ['server/crew/rooms/studio/runtime/apply-plan.js', { boundary: true, gate: 'server/crew/rooms/studio/runtime/stage.js', reason: '方案落地后开第一步' }],
  ['server/crew/rooms/chat/kind.js', { boundary: false, reason: '建房的第一轮：额度是新的' }],
  ['server/crew/rooms/chat/scheduler.js', { boundary: false, reason: '一轮内的主持和发言者：开轮时已经拦过' }],
  ['server/crew/actions/room/run.js', { boundary: false, reason: '确认、回答卡片是接回已经计费的回合；复核是收尾' }],
  ['server/crew/rooms/studio/delivery/handoff.js', { boundary: false, reason: '派活、返工、修复都在一步之内' }],
  ['server/crew/rooms/studio/runtime/review.js', { boundary: false, reason: '叫验收员是收尾' }],
  ['server/crew/rooms/studio/runtime/review/request/round.js', { boundary: false, reason: '复核退回时叫执行官修' }],
  ['server/crew/rooms/studio/runtime/planner-turn.js', { boundary: false, reason: '对规划师的提醒' }],
  ['server/crew/rooms/studio/runtime/planner-routing.js', { boundary: false, reason: '把决定交给规划师' }],
  ['server/crew/rooms/studio/runtime/decision-default.js', { boundary: false, reason: '决策卡到期按推荐项继续：接回已经停着的同一拍，额度在开轮时拦过' }],
  ['server/crew/rooms/studio/runtime/turn-capture-effects.js', { boundary: false, reason: '回合结束后的补交提醒' }],
  ['server/crew/rooms/studio/runtime/resume.js', { boundary: false, reason: '接回一轮：额度已在继续时加过' }],
  ['server/crew/service.js', { boundary: false, reason: '接回一轮后叫醒规划师' }],
])

const filesUnder = dir => readdirSync(dir, { withFileTypes: true })
  .flatMap(entry => (entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)]))
  .map(file => relative(repo, file))

const spendPoints = filesUnder(join(repo, 'server', 'crew'))
  .filter(file => file.endsWith('.js') && !file.endsWith('.test.js'))
  // 端口实现本身定义这些方法，不是调用方。
  .filter(file => !file.includes('/rooms/live/'))
  .filter(file => SPEND_POINT.test(readFileSync(join(repo, file), 'utf8')))

test('every place that can wake a model is registered, and every entry still spends', () => {
  const unknown = spendPoints.filter(file => !SPEND.has(file))
  const stale = [...SPEND.keys()].filter(file => !spendPoints.includes(file))
  assert.deepEqual(unknown, [], `新的花钱入口没有登记：${unknown.join('、')}`)
  assert.deepEqual(stale, [], `登记表里的文件已经不再叫醒模型：${stale.join('、')}`)
})

test('a boundary that starts new work still stops on a spent budget', () => {
  const missing = [...SPEND.entries()]
    .filter(([, entry]) => entry.boundary === true)
    .filter(([, entry]) => !readFileSync(join(repo, entry.gate), 'utf8').includes('pauseForBudget('))
    .map(([file, entry]) => `${file}（应为 ${entry.gate}）`)
  assert.deepEqual(missing, [], `开新活的地方不再拦额度：${missing.join('、')}`)
})
