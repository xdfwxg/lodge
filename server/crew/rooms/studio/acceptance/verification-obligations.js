// 每条契约要求现在什么状态：只读派生，不改任何写入路径。
// 数据源是已有的收据、判定、证据和预览；平台、验收员、规划师读同一份。
// 这是“验证义务账本”的第一期：先证明推导和现有判定等价，再接完成门。
import { REVIEW_STATE, STAGE_STATE } from '../../../../../shared/states.js'
import { currentVerdictOf } from '../../../../../shared/attempt.js'
import { protectedFilesOf } from '../../../protected-files.js'
import { coverageGapsOf } from './coverage.js'
import { humanVisualIdsOf } from './human-visual.js'
import { CHECK_RED, CHECK_UNRUN } from './proofs.js'
import { contractRevisionOf, resultEvidenceFor, reviewState } from './verifiers.js'

const workStagesOf = room => (Array.isArray(room?.stages) ? room.stages : [])
  .map((stage, index) => ({ stage, index }))
  .filter(({ stage }) => stage?.kind === 'deliverable')

// 平台能单独判的才算 machine；没有声明、有例子、要人判、要看图的要求都留给验收员/人。
// 老契约的 outcome 可能没有 acceptance：不能当成“能机器判”，否则执行官补不出检查，
// 机器门会一直退回同一份交付。
const verificationOf = acceptance => {
  if (acceptance === null || typeof acceptance !== 'object') return 'semantic'
  if (acceptance.visual === true) return acceptance.kind === 'judgment' ? 'visual' : 'semantic'
  if (acceptance.kind === 'judgment') return 'semantic'
  if (acceptance.kind !== 'evidence') return 'semantic'
  if (Array.isArray(acceptance.examples) && acceptance.examples.length > 0) return 'semantic'
  return 'machine'
}

const ownerOf = verification => (
  verification === 'machine' ? 'platform' : verification === 'visual' ? 'human' : 'verifier'
)

const bindingReceipt = receipt => (
  receipt?.status === 'passed' &&
  (receipt.vacuous !== true || receipt.mutationStatus === 'killed')
)

// 同一条检查在改版重检里可以跑多次：只认最后一次。否则平台第一次没跑成，
// 后面跑绿了也会被历史收据一直判红。
const latestPerCheckOf = receipts => {
  const latest = new Map()
  for (const receipt of receipts) latest.set(`${receipt.origin ?? 'contract'}\n${receipt.command ?? ''}`, receipt)
  return [...latest.values()]
}

const receiptStateOf = receipts => {
  const current = latestPerCheckOf(receipts)
  if (current.length === 0) return 'open'
  // 跑起来但没过才算红；平台没跑成（命令写错/环境不认）不是执行官的问题。
  if (current.some(receipt => CHECK_RED(receipt))) return 'rejected'
  if (current.some(receipt => CHECK_UNRUN(receipt))) return 'open'
  return current.every(bindingReceipt) ? 'verified' : 'open'
}

const mentionsClause = (entry, clauseId) => (
  entry?.clauseId === clauseId ||
  (Array.isArray(entry?.clauseIds) && entry.clauseIds.includes(clauseId))
)

const verdictProblemOf = ({ verdicts, clauseId }) => {
  for (const verdict of verdicts) {
    const judgment = verdict?.meta?.judgment ?? {}
    if ((Array.isArray(judgment.coverageGaps) ? judgment.coverageGaps : []).some(gap => mentionsClause(gap, clauseId))) {
      return 'planner'
    }
    if ((Array.isArray(judgment.contractConflicts) ? judgment.contractConflicts : []).some(conflict => mentionsClause(conflict, clauseId))) {
      return 'planner'
    }
    if ((Array.isArray(judgment.judgments) ? judgment.judgments : []).some(item => (
      item?.clauseId === clauseId && item?.decision === 'fail'
    ))) return 'executor'
    // 判不了不是交付错：交给规划师补验收方式，不逼验收员猜。
    if ((Array.isArray(judgment.judgments) ? judgment.judgments : []).some(item => (
      item?.clauseId === clauseId && item?.decision === 'uncertain'
    ))) return 'planner'
  }
  return null
}

const coverageCovers = ({ verdicts, outcome }) => verdicts.some(verdict => (
  coverageGapsOf({
    coverage: verdict?.meta?.judgment?.coverage,
    requirements: [outcome],
  }).length === 0
))

const judgePassed = ({ verdicts, clauseId }) => verdicts.some(verdict => (
  (Array.isArray(verdict?.meta?.judgment?.judgments) ? verdict.meta.judgment.judgments : [])
    .some(item => item?.clauseId === clauseId && item?.decision === 'pass')
))

const semanticStateOf = ({ verdicts, outcome, overall }) => {
  const clauseId = outcome.id
  const problem = verdictProblemOf({ verdicts, clauseId })
  if (problem !== null) return { state: 'rejected', route: problem }
  // 验收员逐条判过 pass 的条款就是过了，不因为同一票在别处退回而重开；
  // 只有按覆盖表整体通过的票，才要求整票通过。
  if (judgePassed({ verdicts, clauseId })) return { state: 'verified', route: null }
  if (overall === REVIEW_STATE.pass && coverageCovers({ verdicts, outcome })) return { state: 'verified', route: null }
  return { state: 'open', route: null }
}

const refsOf = ({ receipts, verdicts, clauseId, previews, stage }) => {
  const refs = receipts.map(receipt => receipt.id).filter(Boolean)
  for (const verdict of verdicts) {
    const mentioned = [
      ...(Array.isArray(verdict?.meta?.judgment?.judgments) ? verdict.meta.judgment.judgments : []),
      ...(Array.isArray(verdict?.meta?.judgment?.coverageGaps) ? verdict.meta.judgment.coverageGaps : []),
    ].some(item => mentionsClause(item, clauseId))
    if (mentioned || verdict?.meta?.judgment?.coverage !== undefined) refs.push(verdict.id)
  }
  for (const preview of Array.isArray(previews) ? previews : []) {
    if (Number.isInteger(preview?.stage) && preview.stage === stage && preview?.id !== undefined) refs.push(`preview:${preview.id}`)
  }
  return [...new Set(refs.filter(Boolean))]
}

// 当前这一拍的收据只认这一份交付：交付换了、契约变了，旧收据不跟过来。
// 新收据带自己执行时的契约版本；老收据没有版本时，结果版本对不上就不算。
// 复核门和完成门读同一份，不各算一次“哪张收据还算数”。
export const currentReceiptsOf = ({ events = [], result, stageRevision }) => {
  if (result === undefined || result === null) return []
  const resultRevision = result?.meta?.contractRevision
  const staleResult = Number.isInteger(resultRevision) &&
    Number.isInteger(stageRevision) &&
    resultRevision !== stageRevision
  const current = receipt => (Number.isInteger(receipt?.contractRevision)
    ? !Number.isInteger(stageRevision) || receipt.contractRevision === stageRevision
    : !staleResult)
  return (Array.isArray(events) ? events : [])
    .filter(event => event?.type === 'check.receipt')
    .map(event => event.payload)
    .filter(receipt => (
      receipt?.deliveryId === result.id &&
      Array.isArray(receipt.clauseIds) &&
      receipt.clauseIds.length > 0 &&
      // 机器义务只认契约检查（平台在交付副本里跑的 acceptance）；
      // 证明步骤和验收员反例的收据归各自的事实，不拿来判这条要求。
      (receipt.origin ?? 'contract') === 'contract' &&
      current(receipt)
    ))
}

// 一个阶段里的每条要求一条义务；没有契约的老房间按阶段交付物退化成一条。
export const verificationObligationsOf = ({ room = null, messages = [], events = [] } = {}) => {
  const contract = room?.plan?.contract ?? null
  const outcomes = Array.isArray(contract?.outcomes) ? contract.outcomes : []
  const stages = workStagesOf(room)
  // 要求归属哪一步：依赖只能指向更早步骤，这个映射也是就绪度的唯一来源。
  const ownerStageOf = new Map()
  for (const { stage, index } of stages) {
    for (const id of (Array.isArray(stage?.clauseIds) ? stage.clauseIds : [])) {
      if (!ownerStageOf.has(id)) ownerStageOf.set(id, index)
    }
  }
  const obligations = []
  for (const { stage, index } of stages) {
    const result = resultEvidenceFor(room, null, messages, index)
    const stageRevision = contractRevisionOf(room, index)
    const receipts = currentReceiptsOf({ events, result, stageRevision })
    const review = reviewState({ room, messages, stageIndex: index })
    const verdicts = Array.isArray(review.verdicts) ? review.verdicts : []
    // 人放行过这一步：这一步的账本按“人接受”收口，不把验收员的退回再翻出来。
    const waived = currentVerdictOf(messages, index).released === true
    const visualIds = humanVisualIdsOf({ room, stageIndex: index })
    // 这一步会写受保护文件：它的每条要求都带着更大的爆炸半径，验证不能只靠一条绿检查。
    const stageProtected = protectedFilesOf((Array.isArray(stage?.packages) ? stage.packages : [])
      .flatMap(pkg => (Array.isArray(pkg?.files) ? pkg.files : [])))
    const clauseIds = Array.isArray(stage?.clauseIds) ? stage.clauseIds : []
    const stageOutcomes = outcomes.filter(outcome => (
      clauseIds.length === 0 || clauseIds.includes(outcome.id)
    ))
    const list = stageOutcomes.length > 0
      ? stageOutcomes.map(outcome => ({ outcome, clauseId: outcome.id, label: outcome.statement ?? outcome.id }))
      : [{ outcome: null, clauseId: null, label: stage?.deliverable || stage?.title || '' }]
    for (const item of list) {
      const verification = item.outcome === null
        ? 'semantic'
        : visualIds.has(item.clauseId) ? 'visual' : verificationOf(item.outcome.acceptance)
      const owner = ownerOf(verification)
      let state = 'open'
      let route = owner === 'human' ? 'human' : null
      // 这一条有没有绑住这次改动的平台收据；有的话，语义要求也可以由平台结清。
      const mine = item.clauseId === null ? [] : receipts.filter(receipt => receipt.clauseIds.includes(item.clauseId))
      const settledByReceipt = item.clauseId !== null && receiptStateOf(mine) === 'verified'
      if (verification === 'machine' && item.clauseId !== null) {
        state = receiptStateOf(mine)
        if (state === 'rejected') route = 'executor'
      } else if (verification === 'semantic') {
        if (item.outcome === null) {
          if (review.state === REVIEW_STATE.pass) state = 'verified'
          else if (review.state === REVIEW_STATE.reject) state = 'rejected'
          // 老房/示例房：阶段已经通过，判定可能在消息窗口外或没有单独的结果凭证；
          // 阶段通过是轮次事实，不能因此在界面上把已交付的要求写成“待判”。
          else if (stage?.state === STAGE_STATE.passed) state = 'verified'
          if (state === 'rejected') route = 'executor'
        } else {
          const semantic = semanticStateOf({ verdicts, outcome: item.outcome, overall: review.state })
          state = semantic.state
          route = semantic.route
          // 绑定收据已经结清了这一条：语义残差不挡，和验证深度 machine 一致。
          // 判过没过的仍然按 rejected 走（上面先算）。
          if (state === 'open' && settledByReceipt) state = 'verified'
        }
      }
      if (waived) {
        state = 'waived'
        route = null
      }
      // 风险看爆炸半径和不确定性：受保护文件、视觉、只能人判断的是高风险；
      // 能被绑住这次改动的检查结清的是低风险；其余是常规。
      // 验证深度跟着风险走：高风险永远要人看过或验收员判过，低风险可以只靠绑定检查。
      const highRisk = verification === 'visual' || stageProtected.length > 0 ||
        item.outcome?.acceptance?.kind === 'judgment'
      const risk = highRisk ? 'high' : settledByReceipt ? 'low' : 'normal'
      const depth = highRisk
        ? (verification === 'visual' ? 'human' : 'review')
        : verification === 'visual'
          ? 'human'
          : settledByReceipt ? 'machine' : 'review'
      // 就绪：这一步已经开跑（active/passed），并且它依赖的更早步骤都已经通过。
      // 依赖只允许指向更早步骤，所以正常情况下阶段顺序就是调度器；这里把例外显形。
      const stageReady = stage?.state === STAGE_STATE.active || stage?.state === STAGE_STATE.passed
      const depsReady = (Array.isArray(item.outcome?.dependsOn) ? item.outcome.dependsOn : [])
        .every(dep => {
          const ownerIndex = ownerStageOf.get(dep)
          return ownerIndex === undefined ? false : stages[ownerIndex]?.stage?.state === STAGE_STATE.passed
        })
      obligations.push({
        stage: index,
        clauseId: item.clauseId,
        label: item.label,
        verification,
        owner,
        risk,
        depth,
        ready: stageReady && depsReady,
        state,
        route,
        // 有可识别的复核证据（判定或平台收据）时，完成门可以只读这张账；
        // 都没有时（老房/手动通过的步骤）仍由阶段判定把关，账本不替它断言“没人验过”。
        evidenced: review.state !== REVIEW_STATE.none || receipts.length > 0,
        evidenceRefs: refsOf({
          receipts: item.clauseId === null ? [] : receipts.filter(receipt => receipt.clauseIds.includes(item.clauseId)),
          verdicts,
          clauseId: item.clauseId,
          previews: room?.previews,
          stage: index,
        }),
      })
    }
  }
  const counts = obligations.reduce((out, item) => {
    out.total += 1
    out[item.state] = (out[item.state] ?? 0) + 1
    if (item.owner === 'human') out.human += 1
    if (item.risk === 'high') out.highRisk += 1
    if (item.ready === true) out.ready += 1
    return out
  }, { total: 0, open: 0, verified: 0, rejected: 0, waived: 0, human: 0, highRisk: 0, ready: 0 })
  return { obligations, counts }
}
