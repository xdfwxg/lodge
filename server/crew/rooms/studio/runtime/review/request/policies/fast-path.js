import { JUDGMENT_VERSION, validateJudgment } from '../../../../../../../../shared/judgment.js'
import { acceptanceChecksOf } from '../../../../acceptance/acceptance-checks.js'

// 小任务快路：每条要求都能由平台检查判、检查全绿并绑住改动、没碰受保护文件。
// 这里只产出判定和这一票的消息；会话与收口在 platform-settle。
export const settleFastPath = ({ store, roomId, stageIndex, evidence, acceptance }) => {
  const fastJudgment = {
    version: JUDGMENT_VERSION,
    type: 'verdict',
    decision: 'pass',
    reason: '这一步只有能机器判的要求：检查全绿，并且能区分这次改动。',
    findings: [],
    coverage: [],
    judgments: [],
    outsideDiff: '无',
    stage: stageIndex,
    evidenceId: evidence.id,
    actorId: null,
    at: Date.now(),
    source: 'policy',
    fastPath: true,
  }
  // 判定不完整时退回普通派发，不短路。
  if (validateJudgment(fastJudgment) === null) return { settled: false }
  const verdictMessage = store.appendMessage(roomId, {
    kind: 'verdict',
    authorId: 'system',
    text: fastJudgment.reason,
    meta: {
      pass: true,
      judgment: fastJudgment,
      reason: fastJudgment.reason,
      stage: stageIndex,
      evidenceId: evidence.id,
      review: true,
      platform: true,
      fastPath: true,
      mode: 'bot',
      simulated: false,
      acceptanceChecks: acceptanceChecksOf(acceptance),
    },
  })
  store.appendEvent(roomId, 'review.fast_path', {
    stage: stageIndex,
    evidenceId: evidence.id,
    checks: acceptance.map(item => item.id),
  })
  store.appendMessage(roomId, {
    kind: 'system',
    text: '这一步只有能机器判的要求：检查全绿，交付范围也没有越界；不用再起一轮验收。',
    meta: { kind: 'fast_path', stage: stageIndex },
  })
  return { settled: true, judgment: fastJudgment, verdictMessage, pass: true }
}
