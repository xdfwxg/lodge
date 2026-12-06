import assert from 'node:assert/strict'
import test from 'node:test'
import { COMMAND_BY, STUDIO_COMMANDS, commandRefusal } from './studio-commands.js'

const stage = (kind, state) => ({ kind, state })
const room = ({
  state = 'active', stages = [], mergeConflict = null, round = 'active',
  pendingDecision = null, openQuestion = null, contractApproval = null,
  busyMembers = [], activeRoundId = null,
} = {}) => ({
  state,
  stages,
  mergeConflict,
  pendingDecision,
  openQuestion,
  busyMembers,
  activeRoundId,
  workRound: {
    id: 'round-1',
    status: round,
    ...(contractApproval === null ? {} : { contractApproval }),
  },
})

const ALLOW = 'allow'

// 期望表：每一行就是一条业务决定；改规则必须先改这里。
const EXPECTED = [
  // 命令, 身份, 房间, 阶段, 期望（allow 或拒绝原因的片段）
  ['submit_plan', COMMAND_BY.LEAD, room({ stages: [stage('decision', 'active')] }), 0, ALLOW],
  ['submit_plan', COMMAND_BY.YOU, room({ stages: [stage('decision', 'active')] }), 0, '只有规划师'],
  ['submit_plan', COMMAND_BY.LEAD, room({ state: 'paused', stages: [stage('decision', 'active')] }), 0, '先让房间继续'],
  ['submit_plan', COMMAND_BY.LEAD, room({ stages: [stage('deliverable', 'active')] }), 0, '不是收方案'],
  ['submit_plan', COMMAND_BY.LEAD, room({ stages: [stage('decision', 'passed')] }), 0, '不在等方案'],

  ['verify', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'active')] }), 0, ALLOW],
  ['verify', COMMAND_BY.LEAD, room({ stages: [stage('deliverable', 'active')] }), 0, '只有人'],
  ['verify', COMMAND_BY.YOU, room({ stages: [stage('decision', 'active')] }), 0, '不是交付型'],
  ['verify', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'passed')] }), 0, '不在待验收'],
  ['verify', COMMAND_BY.YOU, room({ state: 'idle', stages: [stage('deliverable', 'active')] }), 0, '不能再发起复核'],

  ['accept', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'active')] }), 0, ALLOW],
  ['accept', COMMAND_BY.SYSTEM, room({ stages: [stage('decision', 'active')] }), 0, ALLOW],
  ['accept', COMMAND_BY.LEAD, room({ stages: [stage('deliverable', 'active')] }), 0, '不能由这个身份'],
  ['accept', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'passed')] }), 0, '不在等你确认'],
  ['accept', COMMAND_BY.YOU, room({ state: 'paused', stages: [stage('deliverable', 'active')] }), 0, '先让房间继续'],

  ['rework', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'active')] }), 0, ALLOW],
  ['rework', COMMAND_BY.LEAD, room({ stages: [stage('deliverable', 'active')] }), 0, '只有人'],
  ['rework', COMMAND_BY.YOU, room({ stages: [stage('decision', 'active')] }), 0, '不能重做'],
  ['rework', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'passed')] }), 0, '不需要重做'],
  ['rework', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'active')], busyMembers: ['worker'] }), 0, '房间还有回合在跑'],

  ['retry', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'active')] }), 0, ALLOW],
  ['retry', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'pending')] }), 0, '不需要重试'],
  ['retry', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'active')], busyMembers: ['worker'] }), 0, '房间还有回合在跑'],

  ['rewind', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'active'), stage('decision', 'pending')] }), 0, ALLOW],
  ['rewind', COMMAND_BY.LEAD, room({ stages: [stage('deliverable', 'passed')] }), 0, ALLOW],
  // 已交付的房间也能退回：人只事后否决，结果摆出来之后才看得清要不要重做。
  ['rewind', COMMAND_BY.YOU, room({ state: 'idle', stages: [stage('deliverable', 'passed')] }), 0, ALLOW],
  ['rewind', COMMAND_BY.SYSTEM, room({ stages: [stage('deliverable', 'active')] }), 0, '不能由这个身份'],
  ['rewind', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'pending')] }), 0, '还没开始'],
  ['rewind', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'active')], busyMembers: ['worker'] }), 0, '房间还有回合在跑'],

  ['resolve_merge', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'active')], mergeConflict: { stage: 0 } }), 0, ALLOW],
  ['resolve_merge', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'active')] }), 0, '没有等你处理的合并冲突'],

  ['start_round', COMMAND_BY.YOU, room({ state: 'active' }), null, ALLOW],
  ['start_round', COMMAND_BY.YOU, room({ state: 'idle' }), null, ALLOW],
  ['start_round', COMMAND_BY.YOU, room({ state: 'paused' }), null, '先让工作室继续'],
  ['start_round', COMMAND_BY.YOU, room({ state: 'active', activeRoundId: 'round-1' }), null, '这一轮还没结束'],
  ['start_round', COMMAND_BY.YOU, room({ state: 'idle', pendingDecision: { status: 'open' } }), null, '还有一件事等你处理'],
  ['start_round', COMMAND_BY.YOU, room({ state: 'idle', openQuestion: '选哪个？' }), null, '还有一件事等你处理'],

  ['stop_round', COMMAND_BY.LEAD, room({ round: 'active' }), null, ALLOW],
  ['stop_round', COMMAND_BY.SYSTEM, room({ round: 'active' }), null, ALLOW],
  ['stop_round', COMMAND_BY.SYSTEM, room({ round: 'planning' }), null, ALLOW],
  ['stop_round', COMMAND_BY.LEAD, room({ round: 'stopped' }), null, '已经停了'],
  ['stop_round', COMMAND_BY.YOU, room({ round: 'active' }), null, '只有规划师'],
  ['reject_plan', COMMAND_BY.YOU, room({ round: 'active' }), null, ALLOW],
  ['reject_plan', COMMAND_BY.YOU, room({ round: 'planning' }), null, ALLOW],
  ['reject_plan', COMMAND_BY.YOU, room({ round: 'stopped' }), null, '已经结束'],
  ['fail_round', COMMAND_BY.SYSTEM, room({ round: 'active' }), null, ALLOW],
  ['fail_round', COMMAND_BY.SYSTEM, room({ round: 'planning' }), null, '已经结束'],
  ['fail_round', COMMAND_BY.YOU, room({ round: 'active' }), null, '只有平台'],
  ['supersede_round', COMMAND_BY.YOU, room({ round: 'active' }), null, ALLOW],
  ['supersede_round', COMMAND_BY.YOU, room({ round: 'planning' }), null, '已经结束'],
  ['supersede_round', COMMAND_BY.YOU, room({ round: 'stopped' }), null, '已经结束'],
  ['resume_round', COMMAND_BY.LEAD, room({ round: 'stopped' }), null, ALLOW],
  ['resume_round', COMMAND_BY.LEAD, room({ round: 'active' }), null, '没有停着'],
  // 系统动作和人用同一张表：入口只取参数，状态与身份都问这里。
  ['submit_work', COMMAND_BY.SYSTEM, room({ stages: [stage('deliverable', 'active')] }), 0, ALLOW],
  ['submit_work', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'active')] }), 0, '只有执行官'],
  ['submit_verdict', COMMAND_BY.SYSTEM, room({ stages: [stage('deliverable', 'active')] }), 0, ALLOW],
  ['submit_verdict', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'active')] }), 0, '只有验收员'],
  ['request_review', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'active')] }), 0, ALLOW],
  ['request_review', COMMAND_BY.YOU, room({ state: 'paused', stages: [stage('deliverable', 'active')] }), 0, '房间在暂停中'],
  ['dispatch', COMMAND_BY.SYSTEM, room({ stages: [stage('deliverable', 'active')] }), 0, ALLOW],
  ['dispatch', COMMAND_BY.SYSTEM, room({ state: 'paused', stages: [stage('deliverable', 'active')] }), 0, '房间在等人'],
  ['ask_decision', COMMAND_BY.LEAD, room(), null, ALLOW],
  ['ask_decision', COMMAND_BY.LEAD, room({ openQuestion: '先回答' }), null, '已经有一张卡'],
  ['ask_question', COMMAND_BY.LEAD, room(), null, ALLOW],
  ['ask_question', COMMAND_BY.LEAD, room({ pendingDecision: { status: 'open' } }), null, '已经有一张卡'],
  ['answer_decision', COMMAND_BY.YOU, room({ pendingDecision: { status: 'open' } }), null, ALLOW],
  ['answer_decision', COMMAND_BY.YOU, room(), null, '没有等你决定'],
  ['answer_question', COMMAND_BY.YOU, room({ openQuestion: '选哪个？' }), null, ALLOW],
  ['answer_question', COMMAND_BY.YOU, room(), null, '没有等你'],
  ['approve_contract', COMMAND_BY.YOU, room({ contractApproval: 'pending' }), null, ALLOW],
  ['approve_contract', COMMAND_BY.YOU, room(), null, '合同不在'],
  ['amend_acceptance', COMMAND_BY.LEAD, room(), null, ALLOW],
  ['amend_acceptance', COMMAND_BY.YOU, room(), null, '只有规划师'],
  ['submit_decision', COMMAND_BY.LEAD, room(), null, ALLOW],
  ['submit_decision', COMMAND_BY.YOU, room(), null, '只有规划师'],
  ['request_scope', COMMAND_BY.SYSTEM, room({ stages: [stage('deliverable', 'active')] }), 0, ALLOW],
  ['request_scope', COMMAND_BY.YOU, room({ stages: [stage('deliverable', 'active')] }), 0, '这个身份不能扩包'],
  ['interrupt', COMMAND_BY.YOU, room(), null, ALLOW],
  ['interrupt', COMMAND_BY.YOU, room({ state: 'idle' }), null, '房间没有在跑'],

]

test('the command matrix allows exactly the documented transitions', () => {
  for (const [command, by, target, index, expected] of EXPECTED) {
    const refusal = commandRefusal({ command, room: target, by, stageIndex: index })
    if (expected === ALLOW) {
      assert.equal(refusal, null, `${command} / ${by} should be allowed`)
      continue
    }
    assert.ok(refusal !== null, `${command} / ${by} should be refused`)
    assert.match(refusal.text, new RegExp(expected), `${command} / ${by} refusal names the reason`)
    assert.ok(['invalid', 'conflict'].includes(refusal.code))
  }
})

test('every command in the catalog has at least one allowed row and one refused row', () => {
  for (const command of STUDIO_COMMANDS) {
    const rows = EXPECTED.filter(([id]) => id === command.id)
    assert.ok(rows.some(row => row[4] === ALLOW), `${command.id} has an allowed case`)
    assert.ok(rows.some(row => row[4] !== ALLOW), `${command.id} has a refused case`)
  }
  // 反过来：期望表不能写一个目录里没有的命令。
  for (const [id] of EXPECTED) assert.ok(STUDIO_COMMANDS.some(command => command.id === id), `${id} exists in the catalog`)
})

test('review busy blocks rework and rewind, and allowBusy is explicit', () => {
  const target = room({ stages: [stage('deliverable', 'active')] })
  const rework = commandRefusal({
    command: 'rework', room: target, by: COMMAND_BY.YOU, stageIndex: 0, params: { reviewBusy: true },
  })
  assert.match(rework.text, /验收员还在看/)
  const rewind = commandRefusal({
    command: 'rewind', room: target, by: COMMAND_BY.YOU, stageIndex: 0, params: { reviewBusy: true },
  })
  assert.match(rewind.text, /验收员还在看/)
  // 规划师在自己的回合里退回：允许忙，但不允许复核还在跑。
  assert.equal(commandRefusal({
    command: 'rewind',
    room: room({ stages: [stage('deliverable', 'active')], busyMembers: ['planner'] }),
    by: COMMAND_BY.LEAD,
    stageIndex: 0,
    params: { allowBusy: true },
  }), null)
})

test('an unknown command is refused instead of silently doing nothing', () => {
  const refusal = commandRefusal({ command: 'delete_everything', room: room({}), by: COMMAND_BY.YOU, stageIndex: 0 })
  assert.deepEqual(refusal, { code: 'invalid', reason: 'unknown', text: '没有这个命令' })
})
