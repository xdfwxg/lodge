import { JUDGMENT_VERSION, validateJudgment } from '../../../../../../../../shared/judgment.js'
import { acceptanceChecksOf } from '../../../../acceptance/acceptance-checks.js'

// 契约里能机器判的要求还没验过：验收员没有可判的机器事实，不起整轮，直接退回。
// 这里只产出判定和那一票的消息；会话与收口在 platform-settle。
export const settleMachineGate = ({ store, roomId, stageIndex, evidence, acceptance, machineBlocked }) => {
  const rejected = machineBlocked.filter(item => item.state === 'rejected')
  const weak = machineBlocked.filter(item => item.state === 'open' && item.evidenceRefs.length > 0)
  const missing = machineBlocked.filter(item => item.state === 'open' && item.evidenceRefs.length === 0)
  const lines = [
    ...(rejected.length === 0 ? [] : [`平台检查没跑绿：${rejected.map(item => `[${item.clauseId}] ${item.label}`).join('、')}。`]),
    ...(weak.length === 0 ? [] : [`这些检查没绑住改动：${weak.map(item => `[${item.clauseId}] ${item.label}`).join('、')}；换一条在改动前会失败的检查。`]),
    ...(missing.length === 0 ? [] : [`这些要求还没有机器检查：${missing.map(item => `[${item.clauseId}] ${item.label}`).join('、')}。`]),
    '执行官要给每条能机器判的要求交一条能在仓库根跑的检查；如果这条要求本来判不了，让规划师把它改成 judgment/visual。',
  ]
  const platformJudgment = {
    version: JUDGMENT_VERSION,
    type: 'verdict',
    decision: 'reject',
    reason: lines.join('\n'),
    findings: [],
    stage: stageIndex,
    evidenceId: evidence.id,
    actorId: null,
    at: Date.now(),
    source: 'policy',
    platformRejected: 'acceptance',
  }
  if (validateJudgment(platformJudgment) === null) return { settled: false, invalid: true }
  const verdictMessage = store.appendMessage(roomId, {
    kind: 'verdict',
    authorId: 'system',
    text: platformJudgment.reason,
    meta: {
      pass: false,
      judgment: platformJudgment,
      reason: platformJudgment.reason,
      stage: stageIndex,
      evidenceId: evidence.id,
      review: true,
      platform: true,
      mode: 'bot',
      simulated: false,
      acceptanceChecks: acceptanceChecksOf(acceptance),
    },
  })
  store.appendEvent(roomId, 'review.short_circuit', {
    stage: stageIndex,
    evidenceId: evidence.id,
    reason: 'machine-gate',
    rejected: rejected.map(item => item.clauseId),
    missing: missing.map(item => item.clauseId),
  })
  return { settled: true, judgment: platformJudgment, verdictMessage, pass: false }
}
