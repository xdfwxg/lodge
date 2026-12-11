import { evidenceView } from '../../../../evidence.js'
import * as log from '../../../../log.js'
import { appendHandoffProjection } from '../../runtime/projection.js'
import { handoffText } from '../../runtime/handoff-text.js'
import { reject } from '../../../../result.js'
import { JUDGMENT_VERSION, LIMITS, validateJudgment } from '../../../../../../shared/judgment.js'
import { beginWriteGuard } from '../../../../workspace/guard.js'
import { applyProbePatch } from '../../delivery/probe-patch.js'
import { runProofs } from '../../delivery/proof-runner.js'
import { evidenceChecksOf, runAcceptance, uncheckedOutcomesOf } from '../acceptance-checks.js'
import { runCheck } from '../../checks/runner.js'
import { artifactSetHashOf, recordCheckReceipt } from '../../checks/receipt.js'
import { recordProofReceipts } from '../../checks/proof-receipts.js'
import { acceptanceCheck } from './checks/acceptance.js'
import { verificationObligationsOf } from '../../acceptance/verification-obligations.js'
import { settleReview } from './settle.js'
import { fastPathOf } from './fast-path.js'
import { acceptanceChecksOf } from '../../acceptance/acceptance-checks.js'
import { CHECK_RED, CHECK_UNRUN } from '../../acceptance/proofs.js'
import { deliveryFactsOf, requiresProofOf } from '../../acceptance/acceptance.js'
import { sanitizeUntrusted } from '../../../../../../shared/untrusted-text.js'
import { stepNumberAt } from '../../../../../../shared/step-label.js'
import { existingTestChangesOf, protectedFilesOf, testChangeFingerprintOf } from '../../../../protected-files.js'
import { roomStatusOf } from '../../../../../../shared/room-status.js'
import { workspaceOf } from '../../runtime/workspace.js'
import { ensureCopyAt } from '../../../../workspace/copies.js'
import { ensurePreviews, verifierShotsOf } from '../../delivery/previews.js'
import { contractRevisionOf, reviewState, verifierIds } from '../../acceptance/verifiers.js'
import { writeGateContext } from '../gate-context.js'
import { taskPackageOf } from '../../../../task-package.js'
import { nextDispatchObligation, openObligationOf } from '../../../../work-obligations.js'
import { reviewGuidanceFor } from '../../../../orchestration/index.js'
import { leadMemberOf, memberOf, workerIds } from '../../../../room-members.js'
import { activeDispatchAssignments } from '../../../../assignments.js'
import { memberDisplayName } from '../../../../members/labels.js'
import { REVIEW_STATE } from '../../../../../../shared/states.js'
import { COMMAND_BY, commandRefusal } from '../../../../../../shared/studio-commands.js'
import { DEFAULT_VERIFIER_VARIANT, verifierPromptOf } from '../../acceptance/review-prompts.js'
import { systemNotice } from '../../../../notices.js'
import { claimsOf } from '../../acceptance/claims.js'
import { INTERNAL_PROMPT_MARKER } from '../../../../internal-prompts.js'
import { decideAcceptanceOutcome, decideClaimNudge, decideReviewRequest, decideReviewerSet, decideReviewRound } from '../../plan/review-request-decision.js'
import { WAIT_KIND, WAIT_TTL_MS, openWait } from '../../../../waits.js'
import { applyRoundEvents } from '../../../../rounds/command.js'
import { requestProofSupplement } from './supplement.js'
import { missingTurnFactsOf } from '../../plan/turn-facts.js'
import { holdForMissingFacts } from '../facts-gate.js'

// 发起一轮复核：算清谁该看、把结果渲染成图、给每位验收员刷新复核副本并送出请求。
// 这里只负责“把请求送到”；收到之后怎么算、算完去哪，是 verdict.js 和 settle.js 的事。
// 一次复核交接的身份：同一份证据、同一位验收员、同一次重发状态就是同一次交接。
// 契约改过之后要按新标准再复核，那是另一次交接：把改契约的时间带上，否则会被当成重复的接力吞掉
// （真房：验收员指出契约缺口 → 规划师改契约 → 平台请求再复核 → handoff.deduped，房间空转）。
export const reviewBeatOf = ({ evidenceId, verifier, retried = false, amendedAt = 0 }) => (
  { evidence: `review:${evidenceId}:${verifier}:${retried ? 'retry' : 'first'}${amendedAt > 0 ? `:a${amendedAt}` : ''}` }
)

export const startReview = async ({ store, roomId, session, stageIndex, handoffTrigger, previews = null, attachments = null, memberEnv = null, refreshCapabilities = null, recheck = false, retried = false, attempts = [], advanceStage = null, sendToMember = null, runCommand = runCheck, emit = null }) => {
  const storedRoom = store.readRoom(roomId)
  // 复核也是这一轮的一拍：先对一次基座能力，再建任务包和 gate-context。
  const room = typeof refreshCapabilities === 'function'
    ? (await refreshCapabilities(storedRoom)) ?? storedRoom
    : storedRoom
  const messages = store.readMessages(roomId)
  const events = typeof store.readEvents === 'function' ? store.readEvents(roomId, 5000) : []
  const decision = decideReviewRequest({
    room,
    stageIndex,
    messages,
    evidenceLedger: store.readEvidence?.(roomId),
    recheck,
  })
  if (decision.ok !== true) reject(decision.code, decision.text)
  const { stage, outcome, ids, evidence, blind } = decision
  let targets = decision.targets
  // 验收检查、证明重跑、反例和补交引用同一份任务内容；这一拍只算一次。
  const receiptTask = taskPackageOf({ room, messages, stage, stageIndex })
  // 执行官要认领这一步的每一条要求，并给每条 evidence 要求一条检查：
  // 平台做集合对账，不靠验收员从整段 diff 反推“做没做、凭什么算做到”。
  // 第一次缺：把结果退回给执行官补齐（或说清为什么没做）；补过还不全，就照常复核，
  // 由验收员按工作本身判——交回的形状替代不了判定。
  const unchecked = uncheckedOutcomesOf({ messages, room, stageIndex })
  const nudge = decideClaimNudge({
    room,
    stage,
    stageIndex,
    messages,
    unchecked,
    workers: workerIds(room),
  })
  if (nudge.action === 'nudge' && typeof sendToMember === 'function') {
    const missed = nudge.missingClaims
    const uncheckedIds = nudge.unchecked
    const preamble = [
      ...(missed.length === 0 ? [] : [`这一步还有要求没被认领：${missed.join('、')}；`]),
      ...(uncheckedIds.length === 0 ? [] : [`这几条要求还没有检查：${uncheckedIds.join('、')}；`]),
    ].join('')
    // 补交也是一次交给引擎的活：目标、契约版本、验收和交付都要在；缺了只能让它猜。
    // 先核对再记账：发不出去的补交不能把“已经催过一次”的额度用掉。
    const supplementFacts = missingTurnFactsOf('supplement', {
      package: receiptTask,
      stageIndex,
      evidence,
      room,
      messages,
    })
    if (supplementFacts.missing.length > 0) {
      holdForMissingFacts({
        store,
        roomId,
        kind: 'supplement',
        stage: stageIndex,
        missing: supplementFacts.missing,
        prefix: '补交',
        extra: { evidenceId: evidence.id },
      })
      return { requested: false, stage: stageIndex, reason: 'facts-missing' }
    }
    // 先把账记上，再真的送出去；送没送到决定这条系统消息怎么说。
    applyRoundEvents({
      store,
      roomId,
      events: [{
        type: 'review.claims_missing',
        payload: { stage: stageIndex, count: nudge.count, unclaimed: missed, unchecked: uncheckedIds },
      }],
    })
    const text = [
      ...(missed.length === 0 ? [] : [`这一步交回的结果没有认领全部契约要求：${missed.join('、')}。做到的那几条，在 lodge_gate_submit_work 的 outcomes 里写上契约 id。`]),
      ...(uncheckedIds.length === 0 ? [] : [`这几条要求还没有检查：${uncheckedIds.join('、')}。把它们写进 submit_work 的 proof.steps，用 outcomes 标出证明的是哪条要求；平台在交付副本里跑。`]),
      '确实没做到的，说明卡在哪，不要硬认领，也不要硬凑检查。',
      INTERNAL_PROMPT_MARKER,
    ].join('\n')
    const supplement = await requestProofSupplement({
      store,
      roomId,
      stageIndex,
      targets: nudge.targets,
      text,
      send: (memberId, body) => sendToMember(memberId, body, { intent: 'rework' }),
    })
    const delivered = supplement.delivered
    store.appendMessage(roomId, {
      kind: 'system',
      text: delivered === nudge.targets.length
        ? `${preamble}已让执行官补交。`
        : delivered > 0
          ? `${preamble}已让 ${delivered}/${nudge.targets.length} 位执行官补交，其余的没送到。`
          : `${preamble}文书没送到执行官；下一步等重试。`,
    })
    return { requested: false, stage: stageIndex, reason: 'handoff', unclaimed: missed, unchecked: uncheckedIds }
  }
  // 上一轮已经收完（到最后一位也没凑够）：直接放下，不用重开。
  if (session.current() !== null && session.current().finished === true) session.dropRound()
  if (session.current() !== null) {
    const previous = session.current()
    if (previous.evidenceId === evidence.id) reject('conflict', '上一次复核还没有结束')
    session.dropRound()
    store.appendEvent(roomId, 'review.restarted', {
      stage: stageIndex,
      from: previous.evidenceId,
      to: evidence.id,
    })
  }
  // 这一拍复核的验收员固定在同一份证据上：补发只找还没回报的那几位，
  // 不把固定组换成“还没回报的子集”，否则后来加入的成员永远凑不齐这一轮。
  // 换了证据或人要求再验一次，就是新的一拍：按当前成员重新固定，票数从零开始。
  const reviewerSet = decideReviewerSet({
    ids,
    stored: stage?.reviewers,
    reviewEvidenceId: stage?.reviewEvidenceId,
    evidenceId: evidence.id,
    recheck,
    verdicts: outcome.verdicts,
  })
  const { fixed, targets: roundTargets, sameEvidence } = reviewerSet
  targets = roundTargets
  if (targets.length === 0) reject('conflict', '所有验收员都已回报')

  const meta = evidence.meta
  const reviewWorkspace = workspaceOf(room)
  const reviewBranch = typeof room.branch === 'string' && room.branch !== '' ? room.branch : room.primaryBranch
  // 复核副本指向的是候选提交；契约检查也跑在这一份上，验收员看到的和平台判的是同一份。
  const reviewRef = typeof meta.candidate === 'string' && meta.candidate !== '' ? meta.candidate : reviewBranch
  // 普通目录没有分支，但仍要从执行官的工作副本刷新复核副本；git 没分支时才不碰。
  const canRefreshCopy = typeof reviewWorkspace.refreshReviewCopy === 'function' &&
    ((typeof reviewBranch === 'string' && reviewBranch !== '') ||
      reviewWorkspace.capabilities?.().vcs !== 'git')
  // 复核这一拍缺事实就不发：验收员看不到交付/契约版本时，只能猜。
  const reviewFacts = missingTurnFactsOf('review', {
    package: receiptTask,
    stageIndex,
    evidence,
    room,
    messages,
  })
  if (reviewFacts.missing.length > 0) {
    holdForMissingFacts({
      store,
      roomId,
      kind: 'review',
      stage: stageIndex,
      missing: reviewFacts.missing,
      prefix: '复核',
      extra: { evidenceId: evidence.id },
    })
    return { requested: false, stage: stageIndex, reason: 'facts-missing' }
  }
  // 验收员先看交付自检的收据；复核副本上的重跑是后一步，不能混进来。
  const selfCheckReceipts = events
    .filter(event => (
      event?.type === 'check.receipt' &&
      event.payload?.deliveryId === evidence.id &&
      event.payload?.phase === 'self-check'
    ))
    .map(event => event.payload)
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
  const redChecks = acceptanceOutcome.red ?? []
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
    if (validateJudgment(platformJudgment) === null) {
      return { requested: false, stage: stageIndex, reason: 'invalid-judgment' }
    }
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
    // 一拍只有一位“平台验收员”的结论：settle 按同一套事实分路——红检查回执行官，例子打架交规划师。
    session.begin({
      stage: stageIndex,
      evidenceId: evidence.id,
      total: 1,
      required: 1,
      passed: 0,
      rejects: 1,
      requests: new Map(),
    })
    settleReview({
      store,
      roomId,
      session,
      room,
      pending: { stage: stageIndex, verifier: 'system', evidenceId: evidence.id, acceptance },
      judgment: platformJudgment,
      gate: null,
      turn: { reply: '' },
      name: '平台',
      pass: false,
      verdictMessage,
      reviewAssignment: null,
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
    if (validateJudgment(platformJudgment) === null) {
      return { requested: false, stage: stageIndex, reason: 'invalid-judgment' }
    }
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
    session.begin({
      stage: stageIndex,
      evidenceId: evidence.id,
      total: 1,
      required: 1,
      passed: 0,
      rejects: 1,
      requests: new Map(),
    })
    settleReview({
      store,
      roomId,
      session,
      room,
      pending: { stage: stageIndex, verifier: 'system', evidenceId: evidence.id, acceptance },
      judgment: platformJudgment,
      gate: null,
      turn: { reply: '' },
      name: '平台',
      pass: false,
      verdictMessage,
      reviewAssignment: null,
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
    if (validateJudgment(fastJudgment) !== null) {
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
      session.begin({
        stage: stageIndex,
        evidenceId: evidence.id,
        total: 1,
        required: 1,
        passed: 1,
        rejects: 0,
        requests: new Map(),
      })
      settleReview({
        store,
        roomId,
        session,
        room,
        pending: { stage: stageIndex, verifier: 'system', evidenceId: evidence.id, acceptance },
        judgment: fastJudgment,
        gate: null,
        turn: { reply: '' },
        name: '平台',
        pass: true,
        verdictMessage,
        reviewAssignment: null,
        advanceStage,
        handoffTrigger,
        emit,
      })
      return { requested: false, stage: stageIndex, reason: 'fast-path' }
    }
  }
  // 平台先把交付渲染成图；能看图的验收员可以核对客观内容，视觉效果由人看。
  // 任务里作为输入的原图也一起附上，验收员不用自己去找参照物。
  const previewTask = taskPackageOf({ room, messages, stage, stageIndex })
  const shots = await ensurePreviews({
    room,
    stageIndex,
    evidence,
    capture: previews?.capture,
    render: previews?.render,
    audit: previews?.audit,
    attachments,
    inputs: previewTask.inputs,
    savePreviews: previews => applyRoundEvents({
      store,
      roomId,
      events: [{ type: 'preview.captured', payload: { previews } }],
    }),
  })
  const reviewGuidance = reviewGuidanceFor(room)
  // 自动重发的上限跟着这一份证据走，并且要能扛过重启：以前它只在内存里，
  // 重启后同一份证据又能再自动重发一次，交接也会再多一条。
  const roundDecision = decideReviewRound({
    ids: fixed,
    outcome,
    stageIndex,
    // 新的一拍从零开始；同一份证据的补发沿用已经收到的通过票。
    recheck: recheck === true || !sameEvidence,
    evidence,
    retried,
    roomRetried: room?.reviewRetried ?? null,
    attempts,
    targets,
  })
  const { alreadyRetried, nextRound } = roundDecision
  session.begin(nextRound)
  applyRoundEvents({
    store,
    roomId,
    events: [{
      type: 'review.retried',
      payload: { stage: stageIndex, at: Date.now(), evidenceId: evidence.id, retried: alreadyRetried, reviewers: [...fixed] },
    }],
  })
  store.appendEvent(roomId, 'review.requested', {
    stage: stageIndex,
    evidenceId: evidence.id,
    verifiers: targets,
  })
  // 复核请求的 @ 由真正产出这份结果的人发出；没有产出人时退回这一步的执行者。
  const evidenceAuthor = typeof evidence.authorId === 'string' && workerIds(room).includes(evidence.authorId)
    ? evidence.authorId
    : ''
  const senderId = evidenceAuthor ||
    (Array.isArray(stage?.assignees) ? stage.assignees : []).find(id => workerIds(room).includes(id)) ||
    workerIds(room)[0] || 'lodge'
  const failures = []
  for (const verifier of targets) {
    const verifierName = memberDisplayName(room, verifier)
    if (typeof verifierName !== 'string' || verifierName === '') {
      failures.push(`${verifier}: 没有成员名字`)
      continue
    }
    const task = taskPackageOf({
      room,
      memberId: verifier,
      messages,
      stage,
      stageIndex,
    })
    // 复核也是一份义务：先确保验收员有一份 open verify 义务，再派复核。
    let verifyObligationId = null
    try {
      const currentRoom = store.readRoom(roomId) ?? room
      const roundId = currentRoom.workRound?.id ?? currentRoom.activeRoundId ?? null
      const obligations = Array.isArray(currentRoom.workRound?.obligations) ? currentRoom.workRound.obligations : []
      const semanticKey = `verify:${stageIndex}:${verifier}`
      const hit = openObligationOf({ obligations, kind: 'verify', stage: stageIndex, ownerMemberId: verifier, semanticKey })
      if (hit !== null) {
        verifyObligationId = hit.id
      } else if (roundId !== null) {
        const obligation = nextDispatchObligation({
          obligations,
          kind: 'verify',
          semanticKey,
          stage: stageIndex,
          ownerMemberId: verifier,
          contractRevision: currentRoom.plan?.contract?.revision ?? null,
          planRevision: currentRoom.planRevision ?? 1,
          scope: { clauseIds: Array.isArray(stage?.clauseIds) ? stage.clauseIds : [] },
        })
        store.appendFacts?.({
          roomId,
          roundId,
          actor: 'platform',
          facts: [{ type: 'obligation.created', idempotencyKey: `obligation:${obligation.id}`, payload: { obligation } }],
        })
        verifyObligationId = obligation.id
      }
      task.identity.obligationId = verifyObligationId
    } catch (error) {
      systemNotice({ store, roomId, text: '复核义务没能落账；这次复核照常继续。', error, show: false })
    }
    if (room.worktrees?.[verifier] !== undefined && canRefreshCopy) {
      try {
        // 复核副本必须和刚才验收的那份一致：优先用证据里的候选提交，分支可能还没跟上。
        // 刷新、探活、重建都由副本生命周期决定；返回的是刷新之后世界上的状态。
        const copy = ensureCopyAt({ workspace: reviewWorkspace, room, path: room.worktrees[verifier], ref: reviewRef })
        // 副本的元数据丢了、平台把它重建回来了：留一条事实，别让下一次只看到“复核没开始”。
        if (copy.repaired || copy.recreated) {
          store.appendEvent(roomId, 'review.copy_repaired', { stage: stageIndex, verifier, recreated: copy.recreated })
        }
      } catch (error) {
        failures.push(`${verifierName}: 复核副本不可用（${error?.message ?? error}）`)
        systemNotice({ store, roomId, text: `${verifierName} 的复核没法开始；待处理。`, error })
        continue
      }
    }
    // 探针在副本刷新之后、复核之前注入缺陷；正常运行时环境变量不存在，这一层是空操作。
    // 补丁要提交成复核副本的 HEAD：验收员从 git 取“干净副本”时看到的也必须是这份缺陷。
    try {
      const patched = applyProbePatch({
        dir: process.env.LODGE_PROBE_REVIEW_PATCH_DIR,
        roomId,
        root: room.worktrees?.[verifier],
        stageIndex,
      })
      if (patched.length > 0) {
        let commit = null
        try {
          commit = workspaceOf(room).submit({
            path: room.worktrees[verifier],
            source: room.sourceRepo ?? room.repoPath ?? '',
            turnId: `probe-${stageIndex}`,
            name: 'review patch',
          })
        } catch {}
        store.appendEvent(roomId, 'probe.review_patch', { stage: stageIndex, verifier, files: patched, commit })
      }
    } catch {}
    // 判定上下文写进验收员自己的副本：gate 在同一个回合里就能核对覆盖表，
    // 写错 clauseId 当场退回让模型补，不用等回合结束、房间再起一回合。
    try {
      const copyRoot = room.worktrees?.[verifier] ?? room.repoPath
      // 复核副本刚刷新过；重写成员环境，门禁才能用这一回合的基座地址和渲染器。
      if (typeof memberEnv === 'function') {
        try {
          await memberEnv({ room: { id: roomId }, memberId: verifier, path: copyRoot, port: room.ports?.[verifier] })
        } catch (error) {
          store.appendEvent(roomId, 'review.env_unwritten', {
            stage: stageIndex,
            verifier,
            reason: String(error?.message ?? error),
          })
        }
      }
      // 每条要求都带上“平台判得了吗”：判得了的不用验收员逐条复述，判不了的才要他写。
      if (!writeGateContext({ path: copyRoot, room, stageIndex, acceptance, task, review: true })) {
        throw new Error('gate-context 写不进去')
      }
    } catch (error) {
      // 门禁靠这份文件在回合内核对覆盖表；写不进去时不拦复核（平台仍会按当前契约验覆盖），
      // 但不能再静默：没有这条记录，现场只会看到“验收员没按最新要求覆盖”，却不知道文件没写成。
      store.appendEvent(roomId, 'review.context_unwritten', {
        stage: stageIndex,
        verifier,
        reason: String(error?.message ?? error),
      })
    }
    const verifierPort = room.ports?.[verifier]
    // 既有测试的改动也在这里：改断言/删检查，等于改判分标准。
    const existingTestChanges = existingTestChangesOf({ files: meta.changedFiles, diff: meta.diff })
    const testChangeFingerprint = testChangeFingerprintOf({ files: existingTestChanges, diff: meta.diff })
    const protectedAll = [...new Set([
      ...protectedFilesOf(meta.changedFiles),
      ...existingTestChanges,
    ])]
    if (protectedAll.length > LIMITS.protectedFiles) {
      failures.push(`${verifierName}: 受保护文件超过 ${LIMITS.protectedFiles} 个，无法逐条确认`)
      systemNotice({ store, roomId, text: `${verifierName} 的复核没法开始：受保护文件太多。` })
      continue
    }
    // 规则只看机械检查盖不住的那些；既有测试的改动由变异测试兜住。
    const protectedFiles = protectedAll
    // 预览在上传目录和交付方副本里，验收员都读不到；复制进它自己的副本再给路径。
    const promptShots = verifierShotsOf({ shots, worktree: room.worktrees?.[verifier] ?? '' })
    const prompt = verifierPromptOf({
      room,
      variant: room.verifierPrompt ?? DEFAULT_VERIFIER_VARIANT,
      stage,
      stageIndex,
      verifier,
      targets,
      ids,
      blind,
      evidence,
      meta,
      shots: promptShots,
      verifierPort,
      protectedFiles,
      reviewGuidance,
      messages,
      acceptance,
      task,
      proofReceipts: selfCheckReceipts,
    })

    const facts = deliveryFactsOf({ evidence })
    const requireProof = requiresProofOf({ stage })
    // 证明由平台在**验收员自己的复核副本**里重跑一次：重跑是副作用，不该交给模型复述命令。
    // 跑出来的事实替换交付方自述的那份，后面的判定只看这一次。
    const submittedProofs = Array.isArray(meta?.proofSubmissions) && meta.proofSubmissions.length > 0
      ? meta.proofSubmissions
      : (meta?.proofSubmission === undefined ? [] : [meta.proofSubmission])
    const reviewProof = requireProof
      ? await runProofs({
        room: { ...room, repoPath: room.worktrees?.[verifier] ?? room.repoPath },
        ref: null,
        behavior: 'preserve',
        provider: workspaceOf(room),
        proofs: submittedProofs,
      }).catch(error => ({ status: 'unsupported', error: String(error?.message ?? error) }))
      : null
    // 复核副本上的证明重跑也是平台检查：每条命令一张收据。
    const proofReceipts = reviewProof === null
      ? []
      : recordProofReceipts({
        store,
        roomId,
        taskContentHash: receiptTask.taskContentHash,
        deliveryId: evidence.id,
        deliveryRef: reviewRef ?? null,
        grant: meta?.grant ?? null,
        proof: reviewProof,
        phase: 'review',
        artifacts: Array.isArray(meta?.outputs) ? meta.outputs : [],
      })
    const proofFacts = reviewProof === null
      ? facts.proof
      : {
        status: reviewProof.status,
        explicit: true,
        weak: false,
        error: reviewProof.error ?? '',
        entries: [],
        failedOutput: reviewProof.error ?? '',
      }
    const request = {
      stage: stageIndex,
      verifier,
      evidenceId: evidence.id,
      // 交付本身的事实只有一份：acceptance.js 的 deliveryFactsOf；
      // 证明那一项在有要求时换成平台在复核副本里实跑出来的结果。
      facts: { ...facts, proof: proofFacts },
      requireProof,
      changedFiles: facts.changedFiles,
      proofStatus: proofFacts.status,
      proofError: proofFacts.error,
      proofFailure: proofFacts.failedOutput,
      // 收据引用：反例和判定共用同一份任务内容与交付身份。
      taskContentHash: receiptTask.taskContentHash,
      grant: meta?.grant ?? null,
      artifactSetHash: artifactSetHashOf(meta?.outputs ?? []),
      artifactCount: Array.isArray(meta?.outputs) ? meta.outputs.length : 0,
      ...(proofReceipts.length === 0 ? {} : { proofReceiptIds: proofReceipts.map(receipt => receipt.id) }),
      protectedFiles,
      // 改既有测试 = 改判分标准：收口前由平台认定，交给契约的主人，不按普通交付放行。
      ...(existingTestChanges.length === 0
        ? {}
        : { existingTestChanges, testChangeFingerprint }),
      // 契约检查的平台结果：PASS 时由 review/checks/acceptance.js 机械核对。
      acceptance,
      privateRoom: blind,
      requestedAt: Date.now(),
    }
    nextRound.requests.set(verifier, request)
    const source = evidenceView(messages).forStage(stageIndex, { kind: 'turn' })?.authorId
    const parent = activeDispatchAssignments(store, roomId, stageIndex)
      .filter(item => item.toMemberId === (source ?? evidence.authorId))
      .at(-1)
      ?? activeDispatchAssignments(store, roomId, stageIndex).at(-1)
      ?? null
    try {
      request.assignment = await handoffTrigger({
        room,
        stage,
        index: stageIndex,
        from: source ?? evidence.authorId ?? leadMemberOf(room)?.id ?? 'you',
        to: verifier,
        reason: 'review',
        prompt,
        privateRoom: blind,
        task,
        evidence,
        verdict: outcome.verdicts?.at(-1) ?? null,
        context: { obligationId: verifyObligationId },
        parentAssignmentId: parent?.id ?? null,
        // 同一份证据、同一位验收员、同一次重发状态 = 同一次交接。重启后重新发起复核时，
        // 交接账本能认出“这一拍已经发过”，不会再多出一条并行的复核。
        // 真的自动重发一次时 retried 变了，那是一拍新的，照常开新的交接。
        beat: reviewBeatOf({ evidenceId: evidence.id, verifier, retried: alreadyRetried, amendedAt: Number(room?.contractAmendedAt ?? 0) }),
      })
      // 复核请求送出即开始等待：预期事件是这位验收员的判定，不是“安静了”。
      openWait({
        store,
        roomId,
        kind: WAIT_KIND.review,
        stage: stageIndex,
        owner: verifier,
        ttlMs: WAIT_TTL_MS.review,
      })
    } catch (error) {
      nextRound.requests.delete(verifier)
      failures.push(`${verifierName}: ${error?.message ?? error}`)
      store.appendMessage(roomId, {
        kind: 'system',
        text: `没能把复核请求发给${verifierName}；待处理。`,
      })
    }
  }
  // 平台刚换了验收员副本（候选提交、探针补丁）：从这一份重新记底，
  // 否则下一位说话人收回合时会把平台的 checkout 当成验收员越界，误拦停整轮。
  if (nextRound.requests.size > 0) beginWriteGuard(store.readRoom(roomId) ?? room)
  // 只 @ 真正收到复核请求的验收员：先送，再投影。
  const requested = [...nextRound.requests.keys()]
  // 有验收员没送到时，从这一拍里删掉；检查点跟着更新，重启后不会把它当成还在看。
  session.sync?.()
  if (requested.length > 0) {
    appendHandoffProjection({
      store,
      roomId,
      room,
      from: senderId,
      targets: requested,
      message: to => handoffText.review({
        names: to.map(verifier => memberDisplayName(room, verifier)).join('、@'),
        stage: stepNumberAt(room.stages, stageIndex) ?? stageIndex + 1,
        title: sanitizeUntrusted(stage.title, 120),
      }),
      meta: {
        stage: stageIndex,
        reason: 'review',
        dedupeKey: `review:${stageIndex}:${evidence.id}:${requested.join(',')}`,
      },
    })
  }
  if (nextRound.requests.size === 0) {
    session.end()
    if (failures.length > 0) log.warn(`[lodge] 复核请求没有发出：${failures.join('；')}`)
    reject('conflict', '复核请求没能发出去；待处理。')
  }
  return { requested: true, stage: stageIndex, verifiers: [...nextRound.requests.keys()] }
}
