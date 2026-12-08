// 工作室的义务：房间欠下的“规划 / 执行 / 验收”，由谁履行是分配。
// 这里只做纯派生；状态和事实由 store 的 work_obligation 投影维护。
import { leadMemberOf, verifierIds } from './room-members.js'

export const WORK_OBLIGATION_KIND = Object.freeze({
  plan: 'plan',
  execute: 'execute',
  verify: 'verify',
})

export const createWorkObligation = ({ id, kind, semanticKey, stage, ownerMemberId, contractRevision, planRevision, attempt = 1, parentObligationId = null, state = 'open', scope = {} }) => ({
  id,
  kind,
  semanticKey,
  stage,
  ownerMemberId,
  attempt,
  parentObligationId,
  state,
  contractRevision,
  planRevision,
  scope,
})

// 对齐阶段（第 0 步）由规划师的一次提交收口，不再另开执行/验收义务。
export const deriveWorkObligations = ({ room } = {}) => {
  const stages = Array.isArray(room?.stages) ? room.stages : []
  const contractRevision = Number.isInteger(room?.plan?.contract?.revision) ? room.plan.contract.revision : null
  const planRevision = Number.isInteger(room?.planRevision) ? room.planRevision : 1
  const list = []
  const lead = leadMemberOf(room)
  if (lead !== null && lead.id !== undefined) {
    list.push(createWorkObligation({
      id: `obl-plan-${lead.id}`,
      kind: WORK_OBLIGATION_KIND.plan,
      semanticKey: `plan:0:${lead.id}`,
      stage: 0,
      ownerMemberId: lead.id,
      contractRevision,
      planRevision,
      state: 'completed',
    }))
  }
  const verifiers = verifierIds(room)
  stages.forEach((stage, index) => {
    if (stage === null || typeof stage !== 'object') return
    if (index === 0) return
    const assignees = Array.isArray(stage.assignees) ? stage.assignees : []
    const packages = Array.isArray(stage.packages) ? stage.packages : []
    assignees.forEach((memberId, packageIndex) => {
      const pkg = packages[packageIndex] ?? null
      // 和派发时用同一个语义键：包在阶段里的位置 + 标题，避免同名包撞在一起。
      const key = `execute:${index}:${packageIndex}:${pkg?.title ?? packageIndex}`
      list.push(createWorkObligation({
        id: `obl-${key}`,
        kind: WORK_OBLIGATION_KIND.execute,
        semanticKey: key,
        stage: index,
        ownerMemberId: memberId,
        contractRevision,
        planRevision,
        scope: {
          packageIndex,
          packageTitle: pkg?.title ?? '',
          clauseIds: Array.isArray(pkg?.clauseIds) ? pkg.clauseIds : (Array.isArray(stage.clauseIds) ? stage.clauseIds : []),
        },
      }))
    })
    for (const verifier of verifiers) {
      const key = `verify:${index}:${verifier}`
      list.push(createWorkObligation({
        id: `obl-${key}`,
        kind: WORK_OBLIGATION_KIND.verify,
        semanticKey: key,
        stage: index,
        ownerMemberId: verifier,
        contractRevision,
        planRevision,
        scope: { clauseIds: Array.isArray(stage.clauseIds) ? stage.clauseIds : [] },
      }))
    }
  })
  return list
}

// 返工、退回、恢复都是同一义务的再次履行：新实例指回旧实例，语义键不变。
export const nextObligationAttempt = (previous, { ownerMemberId = null, reason = 'rework' } = {}) => {
  if (previous === null || previous === undefined || typeof previous !== 'object') return null
  const attempt = Math.max(1, Number(previous.attempt) || 1) + 1
  return {
    ...previous,
    id: `${previous.id}-${reason}-${attempt}`,
    attempt,
    parentObligationId: previous.id,
    ownerMemberId: ownerMemberId ?? previous.ownerMemberId ?? null,
    state: 'open',
  }
}

// 派发时补建义务：同一语义键已有过几次，就开第几次 + 1，并指回最近一次。
export const nextDispatchObligation = ({
  obligations,
  kind,
  stage,
  ownerMemberId,
  semanticKey,
  contractRevision = null,
  planRevision = 1,
  scope = {},
} = {}) => {
  const same = (Array.isArray(obligations) ? obligations : []).filter(item => item?.semanticKey === semanticKey)
  const previous = same.at(-1) ?? null
  const attempt = Math.max(0, ...same.map(item => Number(item?.attempt) || 0)) + 1
  return createWorkObligation({
    id: `obl-${semanticKey}-${attempt}`,
    kind,
    semanticKey,
    stage,
    ownerMemberId,
    attempt,
    parentObligationId: previous?.id ?? null,
    contractRevision,
    planRevision,
    scope,
  })
}

// 派发时按语义键找当前的 open 义务；找不到返回 null，由调用方决定是否补建。
// 语义键必须一起比：同一位成员在同一阶段可能先后欠两个包的工作，
// 只看“谁、哪一步、开着”会把上一包的义务当成这一包的。
export const openObligationOf = ({ obligations, kind, stage, ownerMemberId = null, semanticKey = null }) => {
  const list = Array.isArray(obligations) ? obligations : []
  return list.find(item => (
    item?.kind === kind &&
    (stage === undefined || stage === null || item.stage === stage) &&
    (ownerMemberId === null || item.ownerMemberId === ownerMemberId) &&
    (semanticKey === null || item.semanticKey === semanticKey) &&
    item.state === 'open'
  )) ?? null
}
