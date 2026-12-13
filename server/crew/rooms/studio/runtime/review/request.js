import { evidenceChecksOf, runAcceptance } from '../acceptance-checks.js'
import { runCheck } from '../../checks/runner.js'
import { recordCheckReceipt } from '../../checks/receipt.js'
import { verificationObligationsOf } from '../../acceptance/verification-obligations.js'
import { settlePlatformVerdict } from './request/platform-settle.js'
import { settleRedCheck } from './request/policies/red-check.js'
import { settleMachineGate } from './request/policies/machine-gate.js'
import { settleFastPath } from './request/policies/fast-path.js'
import { prepareReviewRound } from './request/round.js'
import { dispatchReview } from './request/dispatch.js'
import { fastPathOf } from './fast-path.js'
import { sanitizeUntrusted } from '../../../../../../shared/untrusted-text.js'
import { contractRevisionOf } from '../../acceptance/verifiers.js'
import { decideAcceptanceOutcome } from '../../plan/review-request-decision.js'

export { reviewBeatOf } from './request/beat.js'

// 发起一轮复核：准入 → 平台检查/短路 → 送到验收员。
// 三段各自一个模块：round（谁验、能不能开）、这里（机器门与快路）、dispatch（发请求）。
// 收到之后怎么算、算完去哪，是 verdict.js 和 settle.js 的事。
export const startReview = async ({ store, roomId, session, stageIndex, handoffTrigger, previews = null, attachments = null, memberEnv = null, refreshCapabilities = null, recheck = false, retried = false, attempts = [], advanceStage = null, sendToMember = null, runCommand = runCheck, emit = null }) => {
  const prepared = await prepareReviewRound({
    store,
    roomId,
    session,
    stageIndex,
    refreshCapabilities,
    recheck,
    sendToMember,
  })
  if (prepared.ok !== true) return prepared.result
  const {
    room,
    messages,
    stage,
    outcome,
    ids,
    evidence,
    blind,
    targets,
    fixed,
    sameEvidence,
    meta,
    reviewWorkspace,
    reviewRef,
    canRefreshCopy,
    receiptTask,
    unchecked,
    selfCheckReceipts,
  } = prepared.round

  // 契约里能机器判定的部分在平台跑，结果随复核请求一起给验收员；
  // 跑绿之前，任何“通过”都会被改判退回。
  let acceptance = await runAcceptance({
    checks: evidenceChecksOf({ messages, room, stageIndex }),
    room,
    stageIndex,
    ref: reviewRef ?? null,
    baseRef: room.stageBases?.[stageIndex] ?? room.startHead ?? null,
    behavior: stage?.behavior ?? 'change',
    changedFiles: meta.changedFiles,
    runCommand,
  })
  if (acceptance.length > 0) {
    // 每条平台检查一张收据；验收员、返工包和交付卡只带 receiptId。
    acceptance = acceptance.map(item => {
      const receipt = recordCheckReceipt({
        store,
        roomId,
        task: receiptTask,
        // 收据和派生视图用同一个版本源：这一阶段自己那一版契约。
        contractRevision: contractRevisionOf(room, stageIndex),
        deliveryId: evidence.id,
        deliveryRef: reviewRef ?? null,
        grant: meta?.grant ?? null,
        artifacts: Array.isArray(meta?.outputs) ? meta.outputs : [],
        check: item,
      })
      return { ...item, receiptId: receipt.id }
    })
    store.appendEvent(roomId, 'review.acceptance', {
      stage: stageIndex,
      evidenceId: evidence.id,
      checks: acceptance.map(item => ({
        id: item.id,
        receiptId: item.receiptId,
        status: item.status,
        exit: item.exit,
        vacuous: item.vacuous === true,
        mutation: item.mutation ?? 'unknown',
      })),
    })
  }
  // 平台已经能把话说死时，不再起一回合模型复核——验收员的价值在于判断没有机械事实的部分：
  // 红检查是执行官的问题；检查全绿、只有契约例子没对上，两份证明在打架，交契约的主人。
  const acceptanceOutcome = decideAcceptanceOutcome({ acceptance })
  // 平台自己没跑成：检查没红也没绿，这一轮没有事实可判。
  // 不叫验收员（它判不出平台没跑的东西），也不让谁返工（改什么都不会让执行端口好起来）。
  const unrunChecks = acceptanceOutcome.unrun ?? []
  if (acceptanceOutcome.action === 'platform-stalled') {
    store.appendEvent(roomId, 'review.platform_stalled', {
      stage: stageIndex,
      evidenceId: evidence.id,
      checks: unrunChecks.map(item => item.id),
    })
    store.appendMessage(roomId, {
      kind: 'system',
      text: [
        '平台没能跑这次交付的检查，这一步先停下：',
        ...unrunChecks.slice(0, 3).map(item => `- ${sanitizeUntrusted(item.command ?? '', 300)}：${item.status === 'unsupported' ? '这台机器上跑不了' : '没能执行'}`),
        '这不是执行官或验收员的问题；执行端口恢复后再复核。',
      ].join('\n'),
      meta: { kind: 'platform', stage: stageIndex },
    })
    return { requested: false, stage: stageIndex, reason: 'platform' }
  }
  if (acceptanceOutcome.action === 'red-check') {
    const settlement = settleRedCheck({
      store,
      roomId,
      stageIndex,
      evidence,
      acceptance,
      acceptanceOutcome,
    })
    if (settlement.settled !== true) {
      return { requested: false, stage: stageIndex, reason: 'invalid-judgment' }
    }
    // 一拍只有一位“平台验收员”的结论：settle 按同一套事实分路——红检查回执行官，例子打架交规划师。
    settlePlatformVerdict({
      store,
      roomId,
      session,
      room,
      stageIndex,
      evidenceId: evidence.id,
      acceptance,
      judgment: settlement.judgment,
      verdictMessage: settlement.verdictMessage,
      pass: settlement.pass,
      advanceStage: null,
      handoffTrigger,
      emit,
    })
    return {
      requested: false,
      stage: stageIndex,
      reason: 'red-check',
    }
  }
  // 机器门：契约里能机器判的要求，先看平台收据/证明是不是都过了。
  // 缺检查或检查红了，不叫验收员——它没有可以判的机器事实，叫它只会多一轮催问。
  // 用同一份派生义务视图，和房间状态、完成门读同一份口径。
  const gateEvents = typeof store.readEvents === 'function'
    ? store.readEvents(roomId, 5000)
    : (Array.isArray(store.events) ? store.events : [])
  const ledgerObligations = verificationObligationsOf({ room, messages, events: gateEvents }).obligations
  const machineBlocked = ledgerObligations
    .filter(item => item.stage === stageIndex && item.verification === 'machine' && item.state !== 'verified')
  if (machineBlocked.length > 0) {
    const settlement = settleMachineGate({
      store,
      roomId,
      stageIndex,
      evidence,
      acceptance,
      machineBlocked,
    })
    if (settlement.settled !== true) {
      return { requested: false, stage: stageIndex, reason: 'invalid-judgment' }
    }
    settlePlatformVerdict({
      store,
      roomId,
      session,
      room,
      stageIndex,
      evidenceId: evidence.id,
      acceptance,
      judgment: settlement.judgment,
      verdictMessage: settlement.verdictMessage,
      pass: settlement.pass,
      advanceStage: null,
      handoffTrigger,
      emit,
    })
    return {
      requested: false,
      stage: stageIndex,
      reason: 'machine-gate',
    }
  }
  // 小任务快路：每条要求都能由平台检查判、检查全绿并绑住改动、没碰受保护文件和既有测试、
  // 改动都在计划写过的文件里——平台直接落一条判定继续推进，不起整轮验收员。
  const fastPath = fastPathOf({
    room,
    stage,
    obligations: ledgerObligations.filter(item => item.stage === stageIndex),
    acceptance,
    changedFiles: Array.isArray(evidence.meta?.changedFiles) ? evidence.meta.changedFiles : [],
    diff: typeof evidence.meta?.diff === 'string' ? evidence.meta.diff : '',
    unchecked,
  })
  if (fastPath.ok) {
    const settlement = settleFastPath({
      store,
      roomId,
      stageIndex,
      evidence,
      acceptance,
    })
    if (settlement.settled === true) {
      settlePlatformVerdict({
        store,
        roomId,
        session,
        room,
        stageIndex,
        evidenceId: evidence.id,
        acceptance,
        judgment: settlement.judgment,
        verdictMessage: settlement.verdictMessage,
        pass: settlement.pass,
        advanceStage,
        handoffTrigger,
        emit,
      })
      return { requested: false, stage: stageIndex, reason: 'fast-path' }
    }
  }

  return dispatchReview({
    store,
    roomId,
    room,
    session,
    stage,
    stageIndex,
    evidence,
    ids,
    blind,
    outcome,
    fixed,
    targets,
    sameEvidence,
    previews,
    attachments,
    memberEnv,
    recheck,
    retried,
    attempts,
    handoffTrigger,
    acceptance,
    receiptTask,
    selfCheckReceipts,
    messages,
    reviewWorkspace,
    canRefreshCopy,
    reviewRef,
  })
}
