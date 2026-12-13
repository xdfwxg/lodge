import { markBlocked } from '../blocked-write.js'
import { taskPackageOf } from '../../../../task-package.js'
import { missingTurnFactsOf } from '../../plan/turn-facts.js'
import { holdForMissingFacts } from '../facts-gate.js'
import { decideSettlement } from '../../plan/settlement-decision.js'
import { closeAssignment } from '../../../../assignments.js'
import { WAIT_KIND, closeWait } from '../../../../waits.js'
import { BLOCKED_REASON } from '../../../../../../shared/states.js'
import { systemNotice } from '../../../../notices.js'
import { stepNumberAt } from '../../../../../../shared/step-label.js'
import { reviewFactsOf } from './settlement-facts.js'
import { reviewOutcomeOf } from './settlement-routes.js'
import { OUTCOME_RUNNERS } from './outcome-runners.js'
import { checkFingerprintOf, resumePausedForReviewPass } from './settle-helpers.js'

export { checkFingerprintOf, resumePausedForReviewPass }

// 一票落下之后，这一轮复核去哪。
// 这里只做两件事：共享收口（一次终态转移）+ 按路线表分发。
// 每条路线的写入在 outcomes/ 里，各自一个变化原因；判定表在 settlement-routes.js。
export const settleReview = options => {
  const { store, roomId, session, room, pending, judgment, emit = null, verdictMessage } = options
  const round = session.current()
  const waiting = session.waiting()
  // 收口规则和发起复核用的是同一份（reviewStateOf）：够票就过，退票够多就不可能过。
  const decision = decideSettlement({ round, waiting, room, stage: pending.stage })
  const { reachedQuorum, settled } = decision
  // 决定/收尾回合缺事实就不发：规划师看不到交付或当前这一版要求时，只能靠猜。
  const factsProblemOf = (kind, prefix) => {
    const messages = store.readMessages(roomId)
    const packageOf = taskPackageOf({
      room,
      messages,
      stage: room.stages?.[pending.stage] ?? null,
      stageIndex: pending.stage,
    })
    const evidence = messages.find(message => message?.id === pending.evidenceId) ?? null
    const { missing } = missingTurnFactsOf(kind, {
      package: packageOf,
      stageIndex: pending.stage,
      room,
      evidence,
      pending,
      judgment,
      messages,
    })
    if (missing.length === 0) return false
    holdForMissingFacts({
      store,
      roomId,
      kind,
      stage: pending.stage,
      missing,
      prefix,
      extra: { evidenceId: pending.evidenceId },
    })
    // 复核已经收口、这一拍却发不出去：不能让房间看起来还在进行中。
    // 落一个停因，人能看到一张“没能继续”的卡，并从这里重试或退回。
    markBlocked({
      store,
      roomId,
      emit,
      stage: pending.stage,
      reason: BLOCKED_REASON.facts,
    })
    return true
  }
  // 步骤号只算可交付步骤；目标对齐和验收不占号，标题里自带的编号不重复。
  const stepNumber = stepNumberAt(room.stages, pending.stage) ?? pending.stage + 1

  if (!settled) {
    store.appendMessage(roomId, {
      kind: 'system',
      text: `${options.name} ${options.pass ? '通过' : '退回'}；还有 ${waiting.length} 位验收员在看。`,
    })
    return true
  }

  for (const [remainingMember, request] of round.requests) {
    // 这一轮已经不需要它的意见了：交接也要一起收口。
    // 只清定时器会把复核交接永远留在进行中，整轮到最后一格也结不了。
    if (remainingMember !== pending.verifier && request.assignment?.id !== undefined && request.assignment?.id !== null) {
      closeAssignment(store, request.assignment.id, 'cancelled')
    }
    store.appendEvent(roomId, 'review.cancelled', {
      stage: pending.stage,
      verifier: remainingMember,
      reason: reachedQuorum ? '验收意见已经够了' : '验收意见不可能凑齐了',
    })
    // 这一拍已经收口，剩下的人不用再等：等待事实一起清掉。
    closeWait({ store, roomId, kind: WAIT_KIND.review, stage: pending.stage, owner: remainingMember, reason: 'settled' })
  }
  const verifyObligationIds = [...new Set([...round.requests.values()]
    .map(item => item?.assignment?.context?.obligationId)
    .filter(id => typeof id === 'string' && id !== ''))]
  round.requests.clear()
  session.end()
  if (verifyObligationIds.length > 0) {
    try {
      const current = store.readRoom(roomId) ?? room
      const roundId = current.workRound?.id ?? current.activeRoundId ?? null
      if (roundId !== null) {
        store.appendFacts?.({
          roomId,
          roundId,
          actor: pending.verifier,
          facts: verifyObligationIds.map(id => ({
            type: 'obligation.completed',
            idempotencyKey: `obligation:${id}:completed:${verdictMessage.id}`,
            payload: { obligationId: id, state: 'completed' },
          })),
        })
      }
    } catch (error) {
      systemNotice({ store, roomId, text: '复核义务没能收口；判定照常生效。', error, show: false })
    }
  }

  const facts = reviewFactsOf({ ...options, round, decision })
  const route = reviewOutcomeOf(facts)
  const run = OUTCOME_RUNNERS.get(route)
  if (run === undefined) throw new Error(`未知复核收口分路：${route}`)
  return run({ ...options, round, decision, facts, stepNumber, factsProblemOf }, route)
}
