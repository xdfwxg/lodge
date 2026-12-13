import { MAX_STAGE_CONTRACT_RELAYS } from '../../delivery/relay.js'

// 一次复核收口后去哪：有序决策表，首命中生效。
// 这里只读 facts，不写任何事实；表里每一行就是一个变化原因。
// 顺序就是现在的行为：契约问题先于测试改动，测试改动先于通过和退回。
export const reviewOutcomeOf = facts => {
  if (facts.standardEditNeedsDecision) return 'standard-edit'
  if (facts.passedWithUncertain) return 'uncertain'
  if (facts.reachedQuorum) return 'pass'
  if (!facts.verifierRejected) return 'incomplete'
  // 重做预算用完：这一步当场停下问人，不再多绕一圈规划师。
  // 契约矛盾例外：预算管的是“交付还没改对”，矛盾不是再改一次就能解的。
  if (facts.relay.kind === 'human' && facts.relay.reason === 'rework-budget' && facts.conflicts.length === 0) {
    return 'stop-rework-budget'
  }
  // 重做已经在跑时，别同时叫规划师改验收方式：两边会抢同一个回合。
  if (facts.contractRelay && facts.reworkPending) return 'defer-rework'
  // 缺口/例子反复交给规划师改，还是一版版收不了口：停下来问人。
  if (facts.contractRelay && facts.contractRelaysUsed >= MAX_STAGE_CONTRACT_RELAYS) {
    return 'stop-contract-budget'
  }
  if (facts.contractRelay && facts.lead !== null) return 'contract'
  if (facts.relay.kind === 'rework') return 'rework'
  return 'planner-decides'
}

export const REVIEW_OUTCOME_KINDS = Object.freeze([
  'standard-edit',
  'uncertain',
  'pass',
  'incomplete',
  'stop-rework-budget',
  'defer-rework',
  'stop-contract-budget',
  'contract',
  'rework',
  'planner-decides',
])
