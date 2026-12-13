import { JUDGMENT_VERSION, validateJudgment } from '../../../../../../../../shared/judgment.js'
import { acceptanceCheck } from '../../checks/acceptance.js'
import { acceptanceChecksOf } from '../../../../acceptance/acceptance-checks.js'

// 平台在交付上跑红了：不起验收员，直接把红检查作为平台判定。
// 这里只产出判定和那一票的消息；会话与收口在 platform-settle。
export const settleRedCheck = ({ store, roomId, stageIndex, evidence, acceptance, acceptanceOutcome }) => {
  const redChecks = acceptanceOutcome.red ?? []
  const rejection = acceptanceCheck({ pending: { acceptance }, judgment: { decision: 'pass', reason: '' } })
  // 检查给的替身只带决策和理由；落库前补齐完整判定契约（version/type/stage/…），
  // 否则下游 judgmentOf 认不出这条判定，规划师的决定就没人处理（真房：交接停摆）。
  // platformRejected 是平台自己的路由字段，原样留在判定上。
  const platformJudgment = {
    version: JUDGMENT_VERSION,
    type: 'verdict',
    decision: 'reject',
    reason: '交付的检查没有跑绿。',
    findings: [],
    stage: stageIndex,
    evidenceId: evidence.id,
    actorId: null,
    at: Date.now(),
    source: 'policy',
    ...(rejection?.replace ?? {
      decision: 'reject',
      reason: '交付的检查没有跑绿。',
      platformRejected: 'acceptance',
      findings: [],
    }),
  }
  // 交回时点名、却没进交付的文件：这是指挥官能当场修的事，写进退回理由里。
  const missingSubmitted = Array.isArray(evidence.meta?.missingSubmittedFiles)
    ? evidence.meta.missingSubmittedFiles.filter(file => typeof file === 'string' && file !== '')
    : []
  if (missingSubmitted.length > 0) {
    platformJudgment.reason = `${platformJudgment.reason}\n这些文件交回时点过名，但不在这次的交付提交里：${missingSubmitted.join('、')}；检查依赖它们就跑不起来。把它们放进这一步的工作包并提交，或改检查。`
  }
  // 自检：补齐后的判定必须是完整契约，否则下游按“没有判定”处理。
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
    reason: 'red-check',
    red: redChecks.map(item => item.id),
  })
  return { settled: true, judgment: platformJudgment, verdictMessage, pass: false }
}
