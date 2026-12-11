import { evidenceStageOf, evidenceView } from '../../../evidence.js'
// 验收员只看“当前这轮结果证据”上的结论；旧轮的 PASS/REJECT 不参与本轮判定。
import { verifierIds } from '../../../room-members.js'
import { reworkFloor } from '../../../../../shared/attempt.js'
import { verdictPassed } from '../../../../../shared/judgment.js'
import { REVIEW_STATE } from '../../../../../shared/states.js'
export { reworkFloor, verifierIds }

// 本轮复核的验收员在发起复核时固定；加成员不回头改已经发起的这一轮。
const reviewersOf = (room, stageIndex) => {
  const stored = room?.stages?.[stageIndex]?.reviewers
  return Array.isArray(stored) && stored.length > 0 ? stored : verifierIds(room)
}

// “这一轮复核到底怎么了”只有这一个判断：收齐、有一条退回就废、还有人在看。
// 发起复核（request）和收口（settle）都读它，不再各算一次 quorum。
export const reviewStateOf = ({ total, required = total, passed = 0, rejected = 0, missing = [] }) => {
  if (total === 0) return REVIEW_STATE.none
  if (passed >= required) return REVIEW_STATE.pass
  // 退回的票数已经多到不可能再过：不必等剩下的人。
  if (rejected > total - required) return REVIEW_STATE.reject
  // 该说话的人都说了、还是不够：同样按退回收口。
  if (missing.length === 0) return REVIEW_STATE.reject
  return REVIEW_STATE.pending
}

const verdictOutcome = ({ ids, verdicts }) => {
  const total = ids.length
  const required = total
  const passes = verdicts.filter(verdictPassed).length
  const rejects = verdicts.filter(message => !verdictPassed(message))
  const missing = ids.filter(id => !verdicts.some(message => message.authorId === id))
  const state = reviewStateOf({ total, required, passed: passes, rejected: rejects.length, missing })
  return { state, total, required, received: verdicts.length, missing, verdicts, rejects }
}

// 只有真的动过工具或产出文件的回合，才会让之前的证据过期；
// 成员后来补的一句说明不应该把已经验过的结果作废。
const turnDidWork = message => {
  const meta = message.meta ?? {}
  let toolCalls = Number(meta.toolCalls ?? 0)
  if (!Number.isFinite(toolCalls) || toolCalls === 0) {
    try {
      toolCalls = Number(JSON.parse(String(meta.output ?? '')).toolCalls ?? 0)
    } catch {
      toolCalls = 0
    }
  }
  return (Array.isArray(meta.files) && meta.files.length > 0) ||
    (Array.isArray(meta.artifacts) && meta.artifacts.length > 0) ||
    toolCalls > 0
}

const turnFloor = (messages, stageIndex) => (
  evidenceView(messages).all.reduce((floor, message) => (
    message.meta?.kind === 'turn' &&
    evidenceStageOf(message) === stageIndex &&
    turnDidWork(message)
      ? Math.max(floor, message.seq ?? 0)
      : floor
  ), -1)
)

const evidenceFloor = (messages, stageIndex) => Math.max(reworkFloor(messages, stageIndex), turnFloor(messages, stageIndex))

const ledgerOf = (evidence, messages) => {
  const view = evidenceView(messages)
  const fromMessages = view.results
  // 没有独立 ledger 时沿用消息账本（测试和旧调用都走这里）。
  if (!Array.isArray(evidence)) return fromMessages
  // 有 ledger 时以 ledger 为准；只补系统刚写入、ledger 还没带上的结果凭证。
  const fromSystem = view.results.filter(message => message.authorId === 'system')
  const byId = new Map()
  for (const item of [...evidence, ...fromSystem]) {
    const key = item?.id ?? `${item?.seq ?? ''}:${item?.meta?.stage ?? ''}`
    if (!byId.has(key)) byId.set(key, item)
  }
  return [...byId.values()]
}

// 只看最新一条结果证据：执行官交回一次，就对应一次复核。
export const resultEvidenceFor = (room, evidence, messages, stageIndex) => {
  const floor = evidenceFloor(messages, stageIndex)
  return [...ledgerOf(evidence, messages)].reverse().find(item => (
    (item.meta?.stage ?? 0) === stageIndex &&
    (item.seq ?? 0) > floor &&
    item.meta?.kind === 'result' &&
    (room.demo === true || item.meta?.simulated !== true)
  ))
}

// 判定属于它当时看的那版契约：契约一改，旧票作废，必须按新标准重看。
export const contractRevisionOf = (room, stageIndex) => {
  const stageRevision = room?.stages?.[stageIndex]?.contractRevision
  if (Number.isInteger(stageRevision)) return stageRevision
  return Number.isInteger(room?.plan?.contract?.revision) ? room.plan.contract.revision : null
}

export const reviewState = ({ room, evidence, messages, stageIndex }) => {
  const ids = reviewersOf(room, stageIndex)
  const found = resultEvidenceFor(room, evidence, messages, stageIndex)
  if (found === undefined) {
    return { state: 'none', evidence: null, total: ids.length, received: 0, missing: ids, verdicts: [], rejects: [] }
  }
  const floor = reworkFloor(messages, stageIndex)
  const revision = contractRevisionOf(room, stageIndex)
  const latest = new Map()
  for (const message of messages) {
    if (message.kind !== 'verdict' || (message.meta?.stage ?? 0) !== stageIndex) continue
    if ((message.seq ?? 0) <= floor) continue
    if (message.meta?.evidenceId !== found.id) continue
    // 老日志没有 contractRevision：只在两边都有版本时才判过期。
    if (revision !== null && Number.isInteger(message.meta?.contractRevision) && message.meta.contractRevision !== revision) continue
    latest.set(message.authorId, message)
  }
  const verdicts = ids.map(id => latest.get(id)).filter(message => message !== undefined)
  const outcome = verdictOutcome({ ids, verdicts })
  return { ...outcome, evidence: found }
}

// 复核超时是持久事实：最新一条超时标记晚于本阶段最后一次 verdict，才算当前仍超时。
export const latestReviewTimeout = (messages, stageIndex) => [...messages]
  .reverse()
  .find(message => (
    message.kind === 'system' &&
    message.meta?.kind === 'review_timeout' &&
    (message.meta.stage ?? 0) === stageIndex
  ))
