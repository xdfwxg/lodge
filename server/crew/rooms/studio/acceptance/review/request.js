import { evidenceView } from '../../../../evidence.js'
import * as log from '../../../../log.js'
import { appendHandoffProjection } from '../../runtime/projection.js'
import { handoffText } from '../../runtime/handoff-text.js'
import { reject } from '../../../../result.js'
import { REVIEW_REMINDER } from '../../runtime/turn-utils.js'
import { TIME_WINDOWS } from '../../../../../../shared/time-windows.js'
import { JUDGMENT_VERSION, LIMITS, validateJudgment, verdictPassed } from '../../../../../../shared/judgment.js'
import { beginWriteGuard } from '../../../../workspace/guard.js'
import { applyProbePatch } from '../../delivery/probe-patch.js'
import { runProof } from '../../delivery/proof-runner.js'
import { evidenceChecksOf, runAcceptance, uncheckedOutcomesOf } from '../acceptance-checks.js'
import { runCheck } from '../../checks/runner.js'
import { acceptanceCheck } from './checks/acceptance.js'
import { settleReview } from './settle.js'
import { CHECK_RED, CHECK_UNRUN } from '../proofs.js'
import { deliveryFactsOf, requiresProofOf } from '../acceptance.js'
import { sanitizeUntrusted } from '../../../../../../shared/untrusted-text.js'
import { existingTestChangesOf, protectedFilesOf } from '../../../../protected-files.js'
import { roomStatusOf } from '../../../../../../shared/room-status.js'
import { workspaceOf } from '../../runtime/workspace.js'
import { ensureCopyAt } from '../../../../workspace/copies.js'
import { ensurePreviews } from '../../delivery/previews.js'
import { reviewState, verifierIds } from '../verifiers.js'
import { writeGateContext } from '../gate-context.js'
import { reviewGuidanceFor } from '../../../../orchestration/index.js'
import { leadMemberOf, workerIds } from '../../../../room-members.js'
import { activeDispatchAssignments } from '../../../../assignments.js'
import { memberDisplayName } from '../../../../members/labels.js'
import { REVIEW_STATE } from '../../../../../../shared/states.js'
import { COMMAND_BY, commandRefusal } from '../../../../../../shared/studio-commands.js'
import { REVIEW_REMINDER_PROMPT, verifierPromptOf } from '../review-prompts.js'
import { systemNotice } from '../../../../notices.js'
import { claimsOf } from '../claims.js'
import { INTERNAL_PROMPT_MARKER } from '../../../../internal-prompts.js'

// 发起一轮复核：算清谁该看、把结果渲染成图、给每位验收员刷新复核副本并送出请求。
// 这里只负责“把请求送到”；收到之后怎么算、算完去哪，是 verdict.js 和 settle.js 的事。
// 一次复核交接的身份：同一份证据、同一位验收员、同一次重发状态就是同一次交接。
// 契约改过之后要按新标准再复核，那是另一次交接：把改契约的时间带上，否则会被当成重复的接力吞掉
// （真房：验收员指出契约缺口 → 规划师改契约 → 平台请求再复核 → handoff.deduped，房间空转）。
export const reviewBeatOf = ({ evidenceId, verifier, retried = false, amendedAt = 0 }) => (
  { evidence: `review:${evidenceId}:${verifier}:${retried ? 'retry' : 'first'}${amendedAt > 0 ? `:a${amendedAt}` : ''}` }
)

export const startReview = async ({ store, roomId, session, stageIndex, handoffTrigger, previews = null, attachments = null, recheck = false, retried = false, reusePass = false, attempts = [], advanceStage = null, sendToMember = null, runCommand = runCheck, emit = null, interrupt = null }) => {
  const room = store.readRoom(roomId)
  // 谁能发起、阶段和房间在什么状态，只有命令目录说了算。
  const refusal = commandRefusal({ command: 'verify', room: { ...room, state: roomStatusOf(room) }, by: COMMAND_BY.YOU, stageIndex })
  if (refusal !== null) reject(refusal.code, refusal.text)
  const stage = room?.stages?.[stageIndex]
  const messages = store.readMessages(roomId)
  // 默认盲评：验收员只看目标、验收、diff 和证据，不看执行官怎么讲；决策类阶段才放开过程话。
  const blind = room.orchestration === 'critique' || stage?.kind !== 'decision'
  const ledger = store.readEvidence?.(roomId)
  const outcome = reviewState({ room, evidence: ledger, messages, stageIndex })
  // 只换了例子时允许重开：平台按新例子复跑，通了就沿用那一票。
  if (outcome.state === 'pass' && reusePass !== true) reject('conflict', '本阶段验收员已经全部通过')
  // 契约检查刚被规划师改过：同一份证据可以按新的判分标准再复核一次。
  if (outcome.state === 'reject' && recheck !== true) reject('conflict', '验收退了；先重做再检查一次')
  const ids = verifierIds(room)
  if (ids.length === 0) reject('conflict', '房间没有验收员')
  const evidence = outcome.evidence
  if (evidence === undefined || evidence === null) {
    reject('conflict', '还没有本阶段的结果证据')
  }
  // 执行官要认领这一步的每一条要求，并给每条 evidence 要求一条检查：
  // 平台做集合对账，不靠验收员从整段 diff 反推“做没做、凭什么算做到”。
  // 第一次缺：把结果退回给执行官补齐（或说清为什么没做）；补过还不全，就照常复核，
  // 由验收员按工作本身判——交回的形状替代不了判定。
  const claims = claimsOf({ messages, stage, stageIndex })
  const unchecked = uncheckedOutcomesOf({ messages, room, stageIndex })
  // 认领只在这一轮真的用了这一栏时才拿来卡；整轮没写就当还没用上新形状，按工作本身复核。
  const missingClaims = claims.used ? claims.unclaimed : []
  // “每条 evidence 要求都要有一条能跑的检查”是交付的一部分：缺检查时复核不开始，交回执行官补。
  // 认领（claims）还是只催一次——那是形状问题，催过就按工作本身复核。
  const nudges = Number(room.claimNudges?.[stageIndex] ?? 0)
  const mustAddChecks = unchecked.length > 0
  const mustClaim = missingClaims.length > 0 && nudges < 1
  if ((mustAddChecks || mustClaim) && typeof sendToMember === 'function') {
    const assignees = (Array.isArray(stage?.assignees) ? stage.assignees : []).filter(id => workerIds(room).includes(id))
    const targets = assignees.length > 0 ? assignees : workerIds(room)
    if (targets.length > 0) {
      const missed = missingClaims
      const preamble = [
        ...(missed.length === 0 ? [] : [`这一步还有要求没被认领：${missed.join('、')}；`]),
        ...(unchecked.length === 0 ? [] : [`这几条要求还没有检查：${unchecked.join('、')}；`]),
      ].join('')
      // 先把账记上，再真的送出去；送没送到决定这条系统消息怎么说。
      store.updateRound(roomId, current => {
        current.claimNudges = { ...(current.claimNudges ?? {}), [stageIndex]: nudges + 1 }
        return { events: [{ type: 'review.claims_missing', payload: { stage: stageIndex, unclaimed: missed, unchecked } }] }
      })
      const text = [
        ...(missed.length === 0 ? [] : [`这一步交回的结果没有认领全部契约要求：${missed.join('、')}。做到的那几条，在 lodge_gate_submit_work 的 outcomes 里写上契约 id。`]),
        ...(unchecked.length === 0 ? [] : [`这几条要求还没有检查：${unchecked.join('、')}。把它们写进交付里的 lodge-proof.json 的 steps，用 outcomes 标出证明的是哪条要求；平台在交付副本里跑。`]),
        '确实没做到的，说明卡在哪，不要硬认领，也不要硬凑检查。',
        INTERNAL_PROMPT_MARKER,
      ].join('\n')
      let delivered = 0
      for (const worker of targets) {
        try {
          await Promise.resolve(sendToMember(worker, text, { intent: 'rework' }))
          delivered += 1
        } catch {
          // 送不到就不说“已让补交”：房间只写它真做的事。
        }
      }
      store.appendMessage(roomId, {
        kind: 'system',
        text: delivered === targets.length
          ? `${preamble}已让执行官补交。`
          : delivered > 0
            ? `${preamble}已让 ${delivered}/${targets.length} 位执行官补交，其余的没送到。`
            : `${preamble}文书没送到执行官；下一步等重试。`,
      })
      return { requested: false, stage: stageIndex, reason: 'handoff', unclaimed: missed, unchecked }
    }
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
  const targets = recheck ? ids : (outcome.state === REVIEW_STATE.pending ? outcome.missing : ids)
  if (targets.length === 0) reject('conflict', '所有验收员都已回报')

  const meta = evidence.meta
  const reviewBranch = typeof room.branch === 'string' && room.branch !== '' ? room.branch : room.primaryBranch
  // 复核副本指向的是候选提交；契约检查也跑在这一份上，验收员看到的和平台判的是同一份。
  const reviewRef = typeof meta.candidate === 'string' && meta.candidate !== '' ? meta.candidate : reviewBranch
  // 契约里能机器判定的部分在平台跑，结果随复核请求一起给验收员；
  // 跑绿之前，任何“通过”都会被改判退回。
  const acceptance = await runAcceptance({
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
    store.appendEvent(roomId, 'review.acceptance', {
      stage: stageIndex,
      evidenceId: evidence.id,
      checks: acceptance.map(item => ({
        id: item.id,
        status: item.status,
        exit: item.exit,
        vacuous: item.vacuous === true,
        mutation: item.mutation ?? 'unknown',
      })),
    })
  }
  // 平台已经能把话说死时，不再起一回合模型复核——验收员的价值在于判断没有机械事实的部分：
  // 红检查是执行官的问题；检查全绿、只有契约例子没对上，两份证明在打架，交契约的主人。
  const redChecks = acceptance.filter(CHECK_RED)
  // 平台自己没跑成：检查没红也没绿，这一轮没有事实可判。
  // 不叫验收员（它判不出平台没跑的东西），也不让谁返工（改什么都不会让执行端口好起来）。
  const unrunChecks = acceptance.filter(CHECK_UNRUN)
  if (unrunChecks.length > 0 && redChecks.length === 0) {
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
  if (redChecks.length > 0) {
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
        acceptanceChecks: acceptance.map(item => ({
          id: item.id,
          statement: item.statement,
          command: item.command,
          status: item.status,
          exit: item.exit,
          vacuous: item.vacuous === true,
          mutation: item.mutation ?? 'unknown',
        })),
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
  // 契约只换了例子、交付没变：验收员对这份交付已经给过通过，平台按新例子复跑也过了，
  // 沿用那一票——验收没有少，只是没对同一份东西验两遍。
  if (reusePass && acceptance.length > 0 && !acceptance.some(item => CHECK_RED(item))) {
    const prior = [...messages].reverse().find(message => (
      message.kind === 'verdict' &&
      (message.meta?.stage ?? 0) === stageIndex &&
      message.meta?.pass === true &&
      message.meta?.evidenceId === evidence.id
    ))
    if (prior !== undefined) {
      store.appendEvent(roomId, 'review.reused', {
        stage: stageIndex,
        evidenceId: evidence.id,
        verdictId: prior.id,
      })
      store.appendMessage(roomId, {
        kind: 'system',
        text: '只改了验收用的例子；平台按新例子复跑通过，沿用上一次的验收结论。',
      })
      const priorVerifier = typeof prior.meta?.verifier === 'string' && prior.meta.verifier !== ''
        ? prior.meta.verifier
        : (typeof prior.authorId === 'string' ? prior.authorId : 'system')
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
        pending: { stage: stageIndex, verifier: priorVerifier, evidenceId: evidence.id, acceptance },
        judgment: prior.meta?.judgment ?? { decision: 'pass', reason: '' },
        gate: null,
        turn: { reply: '' },
        name: '平台',
        pass: true,
        verdictMessage: prior,
        reviewAssignment: null,
        advanceStage,
        handoffTrigger,
        emit,
      })
      return { requested: false, stage: stageIndex, reason: 'reused-verdict' }
    }
  }
  // 平台先把交付渲染成图；验收员先看图，再回代码核对。
  const shots = await ensurePreviews({
    room,
    stageIndex,
    evidence,
    capture: previews?.capture,
    attachments,
    updateRound: store.updateRound,
  })
  const reviewGuidance = reviewGuidanceFor(room)
  // 自动重发的上限跟着这一份证据走，并且要能扛过重启：以前它只在内存里，
  // 重启后同一份证据又能再自动重发一次，交接也会再多一条。
  const alreadyRetried = retried === true || (
    room?.reviewRetried?.evidenceId === evidence.id && room.reviewRetried.retried === true
  )
  const nextRound = {
    stage: stageIndex,
    evidenceId: evidence.id,
    total: ids.length,
    required: ids.length,
    // 重跑复核是新的一拍：旧判定的票数不带到这一轮里。
    passed: recheck ? 0 : outcome.verdicts.filter(verdictPassed).length,
    rejects: recheck ? 0 : outcome.verdicts.filter(message => !verdictPassed(message)).length,
    requests: new Map(),
    // 前面几拍停下的经过带进来：最后一张收据要能说清“谁、试过什么”。
    attempts: Array.isArray(attempts) ? attempts : [],
    // 平台已经替这一拍自动重发过一次：再失败就交给人，不再自己重试。
    retried: alreadyRetried,
  }
  session.begin(nextRound)
  store.updateRound(roomId, current => {
    current.reviewRetriedAt = Date.now()
    current.reviewRetried = { evidenceId: evidence.id, retried: alreadyRetried, at: Date.now() }
    // 本轮复核的验收员在发起时固定；之后加成员只影响下一轮，不回头改这一轮的结论。
    if (Array.isArray(current.stages) && current.stages[stageIndex] !== undefined) {
      current.stages[stageIndex].reviewers = [...targets]
    }
    return { events: [] }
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
    if (room.worktrees?.[verifier] !== undefined && typeof reviewBranch === 'string' && reviewBranch !== '') {
      try {
        // 复核副本必须和刚才验收的那份一致：优先用证据里的候选提交，分支可能还没跟上。
        // 刷新、探活、重建都由副本生命周期决定；返回的是刷新之后世界上的状态。
        const copy = ensureCopyAt({ workspace: workspaceOf(room), room, path: room.worktrees[verifier], ref: reviewRef })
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
      // 每条要求都带上“平台判得了吗”：判得了的不用验收员逐条复述，判不了的才要他写。
      if (!writeGateContext({ path: copyRoot, room, stageIndex, acceptance })) {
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
    const protectedAll = [...new Set([
      ...protectedFilesOf(meta.changedFiles),
      ...existingTestChangesOf({ files: meta.changedFiles, diff: meta.diff }),
    ])]
    if (protectedAll.length > LIMITS.protectedFiles) {
      failures.push(`${verifierName}: 受保护文件超过 ${LIMITS.protectedFiles} 个，无法逐条确认`)
      systemNotice({ store, roomId, text: `${verifierName} 的复核没法开始：受保护文件太多。` })
      continue
    }
    // 规则只看机械检查盖不住的那些；既有测试的改动由变异测试兜住。
    const protectedFiles = protectedAll
    const prompt = verifierPromptOf({
      room,
      stage,
      stageIndex,
      verifier,
      targets,
      ids,
      blind,
      evidence,
      meta,
      shots,
      verifierPort,
      protectedFiles,
      reviewGuidance,
      messages,
      acceptance,
    })

    const facts = deliveryFactsOf({ evidence })
    const requireProof = requiresProofOf({ stage })
    // 证明由平台在**验收员自己的复核副本**里重跑一次：重跑是副作用，不该交给模型复述命令。
    // 跑出来的事实替换交付方自述的那份，后面的判定只看这一次。
    const reviewProof = requireProof
      ? await runProof({
        room: { ...room, repoPath: room.worktrees?.[verifier] ?? room.repoPath },
        ref: null,
        behavior: 'preserve',
        provider: workspaceOf(room),
      }).catch(error => ({ status: 'unsupported', error: String(error?.message ?? error) }))
      : null
    const proofFacts = reviewProof === null
      ? facts.proof
      : {
        status: reviewProof.status,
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
      protectedFiles,
      // 契约检查的平台结果：PASS 时由 review/checks/acceptance.js 机械核对。
      acceptance,
      privateRoom: blind,
      requestedAt: Date.now(),
      reminder: null,
      noProgress: null,
    }
    nextRound.requests.set(verifier, request)
    request.reminder = setTimeout(() => {
      if (!session.isCurrent(nextRound) || session.requestOf(verifier) !== request) return
      void session.deliver(request, REVIEW_REMINDER_PROMPT).catch(() => {})
    }, REVIEW_REMINDER).unref()
    const lastSignOfLife = () => {
      const latest = [...store.readMessages(roomId)].reverse().find(message => (
        message.authorId === verifier &&
        (message.meta?.authorKind !== 'system') &&
        typeof message.ts === 'number' &&
        message.ts >= request.requestedAt
      ))
      return latest?.ts ?? 0
    }
    // 复核不按时间收口：判定只来自它自己启动的回合，外层唯一保险丝是阶段截止。
    // 只做一件计时的事——90 秒里验收员一次动静都没有，就停下这个回合让复核重试。
    const armNoProgress = () => {
      request.noProgress = setTimeout(() => {
        if (!session.isCurrent(nextRound) || session.requestOf(verifier) !== request) return
        const latest = lastSignOfLife()
        // 有动静但可能只是开头动了一下：只要最后动静还在窗口内，就继续等，不打断。
        if (latest > 0 && Date.now() - latest < TIME_WINDOWS.review.noProgressMs) {
          armNoProgress()
          return
        }
        if (typeof interrupt === 'function') void Promise.resolve(interrupt(verifier)).catch(() => {})
      }, TIME_WINDOWS.review.noProgressMs)
      request.noProgress.unref?.()
    }
    armNoProgress()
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
        evidence,
        verdict: outcome.verdicts?.at(-1) ?? null,
        parentAssignmentId: parent?.id ?? null,
        // 同一份证据、同一位验收员、同一次重发状态 = 同一次交接。重启后重新发起复核时，
        // 交接账本能认出“这一拍已经发过”，不会再多出一条并行的复核。
        // 真的自动重发一次时 retried 变了，那是一拍新的，照常开新的交接。
        beat: reviewBeatOf({ evidenceId: evidence.id, verifier, retried: alreadyRetried, amendedAt: Number(room?.contractAmendedAt ?? 0) }),
      })
    } catch (error) {
      session.clearTimers(request)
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
  if (requested.length > 0) {
    appendHandoffProjection({
      store,
      roomId,
      room,
      from: senderId,
      targets: requested,
      message: to => handoffText.review({
        names: to.map(verifier => memberDisplayName(room, verifier)).join('、@'),
        stage: stageIndex + 1,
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
