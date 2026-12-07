import { INTERNAL_PROMPT_MARKER } from '../../../../internal-prompts.js'
import { appendHandoffProjection } from '../../runtime/projection.js'
import { handoffText } from '../../runtime/handoff-text.js'
import { DECISION_JSON_HINT } from '../../../../../../shared/judgment.js'
import { sanitizeUntrusted } from '../../../../../../shared/untrusted-text.js'
import { stepNumberAt, stepTitleOf } from '../../../../../../shared/step-label.js'
import { leadMemberOf, workerIds } from '../../../../room-members.js'
import { closeAssignment, latestDispatchAssignment } from '../../../../assignments.js'
import { memberDisplayName } from '../../../../members/labels.js'
import { MAX_STAGE_CONTRACT_RELAYS, relayAfterVerdict } from '../../delivery/relay.js'
import { ROOM_STATE } from '../../../../../../shared/states.js'
import { contractRelaysUsedOf, stopForContractBudget, stopForReworkBudget } from './rework-budget.js'
import { reworkPendingOf } from '../../plan/rework-pending.js'
import { decideSettlement } from '../../plan/settlement-decision.js'
import { rememberAcceptanceChecks } from '../suite.js'
import { systemNotice } from '../../../../notices.js'
import { amendAcceptancePrompt } from '../../acceptance/amend-prompt.js'
import { createHash } from 'node:crypto'
import { CHECK_RED } from '../../acceptance/proofs.js'
import { exampleMismatchPrompt } from '../../acceptance/example-prompt.js'
import { OWNER, ownerOfFacts, rejectionFactsOf } from './owners.js'
import { studioWorkerPrompt } from '../prompts.js'
import { writeGateContext } from '../gate-context.js'
import { taskPackageOf } from '../../../../task-package.js'
import { workspaceOf } from '../workspace.js'
import { allowedFilesFor } from '../../delivery/write-boundary.js'
import { nextObligationAttempt } from '../../../../work-obligations.js'
import { WAIT_KIND, closeWait } from '../../../../waits.js'
import { applyRoundChange } from '../../../../rounds/command.js'

// 同一份检查、同样的输出再次跑红，说明再退一次也不会变：这一步该交给人。
// 只认平台亲手跑出来的红（平台拒收），验收员的判定不参与这条。
export const checkFingerprintOf = acceptance => {
  const red = (Array.isArray(acceptance) ? acceptance : []).filter(CHECK_RED)
  if (red.length === 0) return ''
  const digest = text => createHash('sha256').update(String(text ?? '').slice(-200)).digest('hex').slice(0, 12)
  const parts = red
    .map(item => `${item.command ?? ''}|${item.exit ?? ''}|${digest(item.output)}`)
    .sort()
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16)
}

// 一票落下之后，这一轮复核去哪：人还没凑齐就等；凑齐了通过就进下一步/交付，退回就派返工或交给人。
// 平台在这里只做一次裁决，其余地方（发起、单票、计时）都已经把事实写好。
export const settleReview = ({
  store,
  roomId,
  session,
  room,
  pending,
  judgment,
  gate,
  turn,
  name,
  pass,
  verdictMessage,
  reviewAssignment = undefined,
  advanceStage = null,
  handoffTrigger,
  queueWork = null,
  emit = null,
}) => {
  const round = session.current()
  const waiting = session.waiting()
  // 收口规则和发起复核用的是同一份（reviewStateOf）：够票就过，退票够多就不可能过。
  const decision = decideSettlement({ round, waiting, room, stage: pending.stage })
  const { passed, rejected, reachedQuorum, impossible, settled } = decision
  // 步骤号只算可交付步骤；目标对齐和验收不占号，标题里自带的编号不重复。
  const stepNumber = stepNumberAt(room.stages, pending.stage) ?? pending.stage + 1

  if (!settled) {
    store.appendMessage(roomId, {
      kind: 'system',
      text: `${name} ${pass ? '通过' : '退回'}；还有 ${waiting.length} 位验收员在看。`,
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
  const total = round.total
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

  if (reachedQuorum) {
    // 通过就是进展：复核等待期间可能已被“无进展”暂停，不能让一条通过的判定落在暂停的房间里。
    resumePausedForReviewPass(store, roomId)
    store.appendEvent(roomId, 'review.passed', { stage: pending.stage, verifier: pending.verifier, passed, total })
    const current = store.readRoom(roomId) ?? room
    // 真正绑定了这次改动的检查沉淀到项目套件；下个任务对齐时先看到它们。
    try {
      rememberAcceptanceChecks({
        projectId: current.defaultProjectId ?? current.projectId,
        checks: pending.acceptance ?? [],
      })
    } catch {}
    const later = decision.later
    // 没有完成关：验收通过就是完成，不因为验收员“没测过”停一次等人签收。
    // 自动交付只看判定是否过了同一套检查：覆盖、证明、反例、diff 外风险；
    // 工具不可用时的文本判定走同一套检查，不再因为换了入口就降级。
    const autoDeliver = decision.autoDeliver
    // 验收通过就是完成：中间步骤、最后一步签收都由系统直接确认，不再让规划师多回一回合。
    // 规划师的租约要求闭环工具，只回文字的总结会被基座记成“没有交回”，
    // 房间明明验过了却永远落不了地；收口不该成为交付的关口。
    if (typeof advanceStage === 'function') {
      const failText = autoDeliver ? '没能自动交付' : later ? '没能自动进入下一步' : '没能自动收口'
      // 中间步骤通过后，验收员把结果交给规划师；下一步派工由规划师接着做。
      // 否则时间线会从验收员直接跳到“规划师派工”，中间少了换人的交接。
      const passLead = leadMemberOf(current)?.id ?? null
      const nextStage = (current.stages ?? [])
        .slice(pending.stage + 1)
        .find(stage => stage?.kind === 'deliverable')
      if (pass === true && passLead !== null && nextStage !== undefined) {
        appendHandoffProjection({
          store,
          roomId,
          room: current,
          from: pending.verifier,
          targets: [passLead],
          message: to => handoffText.passedNext({
            names: to.map(id => memberDisplayName(current, id)).join('、@'),
            stage: stepNumber,
            title: current.stages?.[pending.stage]?.title ?? '',
          }),
          meta: {
            stage: pending.stage,
            reason: 'review-passed',
            dedupeKey: `review-passed:${current.workRound?.id ?? current.activeRoundId ?? ''}:${pending.stage}:${verdictMessage.id}`,
          },
        })
      }
      const advance = () => Promise.resolve(advanceStage(roomId, pending.stage, { by: 'system', auto: autoDeliver }))
      // 弱证明挡住签收、房间里又没有人接手时，把这一步标成“停下等人”：
      // 否则验收已过的房间会安静地停在原地（真房：停 180 秒没人知道）。
      const markWeakBlocked = () => {
        applyRoundChange(store, roomId, current => {
          if (current.blocked?.stage === pending.stage && current.blocked?.reason === 'proof-weak') return null
          current.blocked = { stage: pending.stage, reason: 'proof-weak', at: Date.now() }
          return { events: [{ type: 'stage.blocked', payload: { stage: pending.stage, reason: 'proof-weak' } }] }
        })
      }
      void advance()
        .then(result => {
          if (result === null || result?.ok !== false) return result
          const blockers = Array.isArray(result.fields?.blockers) ? result.fields.blockers : []
          const weak = blockers.some(item => item?.code === 'proof-weak')
          // 这一步一个文件都没改：它本身就是一次验证，按“行为不变”收口。
          // 交付的改动必须由前面某一步的检查绑住；把验证步骤当行为变更，会要求它证明一件它没做的事。
          // 前面也没有绑住的证明时不做这个转换：整轮没有东西能证明“改了什么”，交回人去定。
          const boundEarlier = (store.readMessages(roomId) ?? []).some(message => (
            message?.kind === 'evidence' &&
            Number(message.meta?.stage ?? 0) < pending.stage &&
            message.meta?.proof?.status === 'verified' &&
            message.meta?.proof?.weak !== true
          ))
          const unchanged = weak &&
            boundEarlier &&
            Array.isArray(pending.changedFiles) &&
            pending.changedFiles.length === 0
          if (!unchanged) {
            if (weak) markWeakBlocked()
            store.appendMessage(roomId, { kind: 'system', text: `验收通过了，但${failText}：${result.error ?? '待处理'}。` })
            return result
          }
          const stageNow = store.readRoom(roomId)?.stages?.[pending.stage]
          if (stageNow?.behavior === 'preserve') {
            markWeakBlocked()
            store.appendMessage(roomId, { kind: 'system', text: `验收通过了，但${failText}：${result.error ?? '待处理'}。` })
            return result
          }
          applyRoundChange(store, roomId, current => {
            const target = current.stages?.[pending.stage]
            if (target === undefined || target.behavior === 'preserve') return null
            target.behavior = 'preserve'
            return { events: [{ type: 'stage.verification_only', payload: { stage: pending.stage } }] }
          })
          store.appendMessage(roomId, {
            kind: 'system',
            text: '这一步没有改文件，按验证步骤收口；交付的改动由前面的检查绑定。',
            meta: { kind: 'verification_only', stage: pending.stage },
          })
          return advance().then(second => {
            if (second !== null && second?.ok === false) {
              markWeakBlocked()
              store.appendMessage(roomId, { kind: 'system', text: `验收通过了，但${failText}：${second.error ?? '待处理'}。` })
            }
            return second
          })
        })
        .catch(error => {
          systemNotice({ store, roomId, text: `验收通过了，但${failText}；待处理。`, error })
        })
      return true
    }
    // 没有推进端口时（旧装配或测试），退回让规划师收尾的交接。
    const passLead = leadMemberOf(room)?.id
    appendHandoffProjection({
      store,
      roomId,
      room,
      from: pending.verifier,
      targets: [passLead],
      message: to => handoffText.allPassed({ names: to.map(id => memberDisplayName(room, id)).join('、@') }),
      // 收尾也是一次交接：让时间线看见验收员把结果交给规划师，别让它像凭空说话。
      meta: {
        stage: pending.stage,
        reason: 'summary',
        // 一次验收轮次一条收尾；返工后再过也要有自己的一条。
        dedupeKey: `summary:${pending.stage}:${pending.evidenceId ?? ''}:${passLead ?? ''}`,
      },
    })
    const lead = leadMemberOf(room)?.id
    if (typeof lead === 'string' && lead !== '') {
      const stage = room.stages?.[pending.stage]
      const stageTitle = stage?.title ?? ''
      // 收尾也是一次成员之间的交接：验收员把结果交给规划师。
      void handoffTrigger({
        room,
        stage,
        index: pending.stage,
        from: pending.verifier,
        to: lead,
        reason: 'summary',
        prompt: [
          `第 ${stepNumber} 步「${stepTitleOf(stageTitle)}」验收通过。`,
          '请在群里用两三句话总结这一步的结果和下一步；不要改文件，也不要再派活。',
          INTERNAL_PROMPT_MARKER,
        ].join('\n'),
        parentAssignmentId: reviewAssignment?.id ?? null,
        // 同一份证据只叫一次收尾；换了一份证据是新的一拍。没有证据 id 时宁可再叫一次，也不静默吞掉。
        beat: pending.evidenceId ? { evidence: String(pending.evidenceId) } : { fresh: true },
      }).catch(error => {
        systemNotice({ store, roomId, text: '没能叫规划师收尾；这一步仍等你确认。', error })
      })
    }
  } else {
    // 没有一位验收员真的判了“不通过”：这一轮只是没凑齐（超时、判定无效）。
    // 这不是把执行官的工作退回——退回会让它按一条并不存在的意见重做。
    // 让房间停在“复核没拿到结论”，人可以再叫一次复核，或自己决定退回重做。
    const rejectedByVerifier = (round.rejects ?? 0) > 0
    if (!rejectedByVerifier) {
      store.appendEvent(roomId, 'review.incomplete', {
        stage: pending.stage,
        passed,
        total,
        reason: round.finishReason ?? 'timeout',
      })
      return true
    }
    // 否决时的检查也留下：它刚抓到了问题，下个任务先跑。
    try {
      rememberAcceptanceChecks({
        projectId: room.defaultProjectId ?? room.projectId,
        checks: pending.acceptance ?? [],
      })
    } catch {}
    const stage = room.stages?.[pending.stage]
    const stageTitle = stage?.title ?? ''
    // 平台改判过的（证明、契约检查、整轮目标对账）用平台写的理由；
    // 用模型原文会把“通过”当成退回意见交给执行官。平台理由里带命令输出，
    // 截到 300 字会把证据截掉，给执行官留够长度。
    const platformRejected = typeof judgment.platformRejected === 'string' ? judgment.platformRejected : ''
    const platformReason = platformRejected !== ''
    const reason = String(
      platformReason
        ? judgment.reason
        : gate === null ? (turn.reply ?? '') : judgment.reason,
    ).trim().slice(0, platformReason ? 1500 : 300)
    // 只是覆盖缺口：契约里的检查没盯住这条要求，不是实现不对。
    // 改派规划师改契约（平台按新标准重跑检查、重新复核），别让执行官重做一份本来对的交付。
    const gaps = (Array.isArray(judgment?.coverageGaps) ? judgment.coverageGaps : [])
      .filter(gap => gap !== null && typeof gap === 'object')
    // 交付本身错了（契约检查跑红、judgment 要求判不通过，或一条带可复跑 check 的
    // blocker/major finding）才回执行官重做；只有覆盖缺口是契约问题，交规划师。
    // 验收员不带 check 的主观判断不是判据；带 check 的 blocker/major 是能撞交付的事实。
    const findingFailed = (Array.isArray(judgment?.findings) ? judgment.findings : [])
      .some(item => (
        (item?.severity === 'blocker' || item?.severity === 'major') &&
        typeof item?.check === 'string' && item.check.trim() !== ''
      ))
    const judgmentFailed = (Array.isArray(judgment?.judgments) ? judgment.judgments : [])
      .some(item => item?.decision === 'fail') || findingFailed
    const checkRed = (Array.isArray(pending.acceptance) ? pending.acceptance : [])
      .some(item => item?.status === 'failed')
    // 返工路线先算出来：主人只读事实，不看分支顺序。
    const targets = (Array.isArray(stage?.assignees) ? stage.assignees : [])
      .filter(id => workerIds(room).includes(id))
    const workers = targets.length > 0 ? targets : workerIds(room)
    const reworksUsed = store.readMessages(roomId).filter(message => (
      message.kind === 'rework' && (message.meta?.stage ?? 0) === pending.stage
    )).length
    const relay = relayAfterVerdict({
      pass: false,
      reworksUsed,
      mergeConflict: room.mergeConflict?.stage === pending.stage,
      targets: workers,
    })
    // 重做预算用完：这一步当场停下问人，不再多绕一圈规划师。
    if (relay.kind === 'human' && relay.reason === 'rework-budget') {
      return stopForReworkBudget({ store, roomId, stage: pending.stage, emit })
    }
    // 一次复核失败的“事实 → 主人”只在 owners.js 写在表里；这里只按主人分路。
    const facts = rejectionFactsOf({
      platformRejected,
      redAcceptance: checkRed,
      judgmentFailed,
      gapCount: gaps.length,
      relay: relay.kind,
    })
    const owner = facts.length === 0
      ? (relay.kind === 'rework' ? OWNER.executor : OWNER.planner)
      : ownerOfFacts(facts)
    // 缺口是契约问题：只要这一拍没有交付本身的事实，就由规划师改契约。
    const gapOnly = owner === OWNER.planner && facts.includes('coverage-gap') && !facts.includes('example-mismatch')
    const contractRelay = owner === OWNER.planner &&
      (facts.includes('coverage-gap') || facts.includes('example-mismatch'))
    // 重做已经在跑时，别同时叫规划师改验收方式：两边会抢同一个回合，
    // 规划师看起来在替执行官干活。缺口留给重做回来后的下一次复核。
    if (contractRelay &&
      reworkPendingOf({ messages: store.readMessages(roomId), stageIndex: pending.stage })) {
      store.appendMessage(roomId, {
        kind: 'system',
        text: '重做还在跑；检查的缺口等它回来再补。',
      })
      store.appendEvent(roomId, 'review.gap_deferred', {
        stage: pending.stage,
        gaps: gaps.map(gap => gap.clauseId ?? ''),
      })
      return true
    }
    // 缺口/例子反复交给规划师改，还是一版版收不了口：和重做预算一样停下来问人，
    // 不再开下一轮“规划师改契约、验收员再退”。
    if (contractRelay) {
      const events = typeof store.readEvents === 'function' ? store.readEvents(roomId, 5000) : []
      if (contractRelaysUsedOf({ events, stage: pending.stage }) >= MAX_STAGE_CONTRACT_RELAYS) {
        return stopForContractBudget({ store, roomId, stage: pending.stage, emit })
      }
    }
    if (gapOnly) {
      const lead = leadMemberOf(room)?.id
      if (typeof lead === 'string' && lead !== '') {
        store.appendEvent(roomId, 'review.contract_gap_routed', {
          stage: pending.stage,
          verifier: pending.verifier,
          gaps: gaps.map(gap => gap.clauseId ?? ''),
        })
        store.appendMessage(roomId, {
          kind: 'system',
          text: '验收员指出有几条要求没有检查盯着；交给规划师补上，不重做交付。',
        })
        // 换人先落卡：投递失败也要让人知道这一棒交给了规划师。
        appendHandoffProjection({
          store,
          roomId,
          room,
          from: pending.verifier,
          targets: [lead],
          message: to => handoffText.missingCheck({ names: to.map(id => memberDisplayName(room, id)).join('、@') }),
          meta: {
            stage: pending.stage,
            reason: 'decision',
            dedupeKey: `amend:${pending.stage}:${verdictMessage.id}:${lead}`,
          },
        })
        void handoffTrigger({
          room,
          stage,
          index: pending.stage,
          from: pending.verifier,
          to: lead,
          reason: 'decision',
          prompt: amendAcceptancePrompt({
            stageIndex: pending.stage,
            stageTitle,
            gaps,
            room,
          }),
          parentAssignmentId: reviewAssignment?.id ?? null,
          beat: pending.evidenceId ? { evidence: String(pending.evidenceId) } : { fresh: true },
        }).catch(error => {
          systemNotice({ store, roomId, text: '没能叫规划师补上检查；稍后会自动再试。', error })
        })
        return true
      }
    }
    // 检查全绿、只有契约例子没对上：两份证明在打架，平台不判谁错，交契约的主人。
    // 规划师要么退回执行官（实现没做到），要么改掉例子（契约写错）。
    if (owner === OWNER.planner && facts.includes('example-mismatch')) {
      const lead = leadMemberOf(room)?.id
      if (typeof lead === 'string' && lead !== '') {
        const examples = (Array.isArray(pending.acceptance) ? pending.acceptance : [])
          .filter(item => item?.exampleProbe?.status === 'mismatched')
          .map(item => ({ id: item.id, ...item.exampleProbe }))
        store.appendEvent(roomId, 'review.example_routed', {
          stage: pending.stage,
          verifier: pending.verifier,
          examples: examples.map(item => item.id ?? ''),
        })
        // 同一份交付问过两次还没定下来：不再绕圈，直接交给人。
        // 契约例子反复对不上，说明要么实现没做到、要么例子写错——这是人的一件事，不是再问一次。
        const asked = (store.readMessages(roomId) ?? []).filter(message => (
          message.meta?.kind === 'example_routed' &&
          message.meta?.evidenceId === pending.evidenceId
        )).length
        if (asked >= 2) {
          store.appendMessage(roomId, {
            kind: 'system',
            text: '例子和交付两次都对不上；这一步交给你定：退回重做，或改目标里的例子。',
            meta: { kind: 'example_stuck', stage: pending.stage },
          })
          store.appendEvent(roomId, 'review.example_stuck', {
            stage: pending.stage,
            evidenceId: pending.evidenceId,
          })
          return true
        }
        store.appendMessage(roomId, {
          kind: 'system',
          text: '检查都绿了，但例子没对上；交给规划师判断是改实现还是改例子。',
          meta: { kind: 'example_routed', stage: pending.stage, evidenceId: pending.evidenceId },
        })
        // 换人先落卡：投递失败也要让人知道这一棒交给了规划师。
        appendHandoffProjection({
          store,
          roomId,
          room,
          from: pending.verifier,
          targets: [lead],
          message: to => handoffText.exampleMismatch({ names: to.map(id => memberDisplayName(room, id)).join('、@') }),
          meta: {
            stage: pending.stage,
            reason: 'decision',
            dedupeKey: `example:${pending.stage}:${verdictMessage.id}:${lead}`,
          },
        })
        void handoffTrigger({
          room,
          stage,
          index: pending.stage,
          from: pending.verifier,
          to: lead,
          reason: 'decision',
          prompt: exampleMismatchPrompt({
            stageIndex: pending.stage,
            stageTitle,
            examples,
            reason,
            room,
          }),
          parentAssignmentId: reviewAssignment?.id ?? null,
          // 问的是“这几条例子和交付对不上”：例子变了就是新问题，必须真的再问一次。
          // 只按证据 id 去重的话，规划师改完契约后平台会以为“已经问过”，一声不响地把房间晾住（真房 18 分钟）。
          // 每问一次就是一个新问题：例子内容可能一模一样（项目刚改、例子还那样），
          // 但“再问一次”本身是新的。只按内容去重会让第二次问被悄悄吞掉（真房：第二次没发出去，房间晾住）。
          // 所以这一拍说的是 fresh，而不是拼一个“证据 + 指纹 + 次数”的键。
          beat: { fresh: true },
        }).then(sent => {
          // 交接如果被去重吞掉（返回的是旧的那份），房间必须知道：否则它停在这里，没人看得见。
          if (sent !== null && sent !== undefined && sent.status !== 'sent') {
            store.appendMessage(roomId, {
              kind: 'system',
              text: '这次交接和之前一次完全相同，没有重复发出；这一步还停在这里。',
              meta: { kind: 'handoff_deduped', stage: pending.stage },
            })
          }
        }).catch(error => {
          systemNotice({ store, roomId, text: '没能叫规划师判断例子；稍后会自动再试。', error })
        })
        return true
      }
    }
    if (relay.kind === 'rework') {
      // 验收员直接交回执行官；规划师不转达退回，只在最后收尾。
      store.appendEvent(roomId, 'review.rework_routed', {
        stage: pending.stage,
        verifier: pending.verifier,
        targets: relay.targets,
        reworksUsed,
      })
      const parallel = relay.targets.length > 1
      const blockerFindings = (Array.isArray(judgment?.findings) ? judgment.findings : [])
        .filter(item => item !== null && typeof item === 'object' && (item.severity === 'blocker' || item.severity === 'major'))
        .slice(0, 5)
      // 退回不只是一句结论：验收员写的每条问题都带复现方式，执行官先照着跑再改，别按一句话猜。
      const findingLines = blockerFindings.flatMap(item => [
        `- ${sanitizeUntrusted(item.title ?? '问题', 200)}`,
        ...(typeof item.evidence === 'string' && item.evidence.trim() !== '' ? [`  现象：${sanitizeUntrusted(item.evidence, 600)}`] : []),
        ...(typeof item.check === 'string' && item.check.trim() !== '' ? [`  检查：${sanitizeUntrusted(item.check, 400)}`] : []),
      ])
      // 覆盖缺口不是“实现不对”，而是“这条要求没有被检查盯住”：写清楚哪条、为什么。
      const gapLines = (Array.isArray(judgment?.coverageGaps) ? judgment.coverageGaps : [])
        .map(gap => `- 覆盖缺口 [${sanitizeUntrusted(gap.clauseId ?? '', 40)}]：${sanitizeUntrusted(gap.why ?? '', 300)}`)
      const problemLines = [...findingLines, ...gapLines]
      const baseNote = reason === '' ? '按验收意见重做这一步。' : reason
      const note = problemLines.length === 0
        ? baseNote
        : [
          baseNote,
          `不合格报告（第 ${reworksUsed + 1} 次）：`,
          ...problemLines,
          '先把这些检查加成测试用例（期望值按目标原话写），再改实现，直到它们全绿。',
        ].join('\n')
      const platformRejected = typeof judgment.platformRejected === 'string' && judgment.platformRejected !== ''
      const fingerprint = platformRejected ? checkFingerprintOf(pending.acceptance) : ''
      // 同一份检查、同样的输出已经退过一次：再退一次也不会变，交给人定。
      if (fingerprint !== '') {
        const prior = (store.readMessages(roomId) ?? []).filter(message => (
          message.kind === 'rework' &&
          message.meta?.stage === pending.stage &&
          message.meta?.source === 'platform' &&
          message.meta?.checkFingerprint === fingerprint
        ))
        if (prior.length >= 1) {
          store.appendEvent(roomId, 'review.check_stuck', { stage: pending.stage, fingerprint })
          store.appendMessage(roomId, {
            kind: 'system',
            text: '同一条检查两次都没过；这一步交给你定：改验收要求、换一条检查，或者退回重做。',
            meta: { kind: 'check_stuck', stage: pending.stage },
          })
          applyRoundChange(store, roomId, current => {
            current.blocked = { stage: pending.stage, reason: 'check-stuck', at: Date.now() }
            return { events: [{ type: 'stage.blocked', payload: { stage: pending.stage, reason: 'check-stuck' } }] }
          })
          return true
        }
      }
      // 返工账本要留下这一笔：预算计数和后续复核的 floor 都只认 rework。
      const reworkNote = store.appendMessage(roomId, {
        kind: 'rework',
        authorId: 'system',
        text: '验收退回，执行官重做。',
        meta: {
          stage: pending.stage,
          // 平台亲手跑出来的拒收（证明跑不起来、反例跑红）记在平台名下，不写成验收员的判定。
          source: platformRejected ? 'platform' : 'verifier',
          ...(fingerprint === '' ? {} : { checkFingerprint: fingerprint }),
          note,
          verdictId: verdictMessage.id,
        },
      })
      // 不合格报告是一等事实：哪条条款、什么现象、怎么复跑、第几次。
      // 它和执行官视图一起送出；不再只发一段说明。
      const ncr = {
        id: `ncr-${verdictMessage.id}`,
        verdictId: verdictMessage.id,
        evidenceId: pending.evidenceId ?? null,
        obligationId: null,
        clauseIds: [...new Set((Array.isArray(gaps) ? gaps : []).map(gap => gap?.clauseId).filter(Boolean))],
        findings: blockerFindings.map(item => ({
          title: item.title ?? '',
          severity: item.severity ?? '',
          evidence: item.evidence ?? '',
          check: item.check ?? '',
        })),
        gaps: (Array.isArray(gaps) ? gaps : []).map(gap => ({ clauseId: gap?.clauseId ?? '', why: gap?.why ?? '' })),
        reason,
        source: platformRejected ? 'platform' : 'verifier',
        attempt: reworksUsed + 1,
        contractRevision: Number.isInteger(room.plan?.contract?.revision) ? room.plan.contract.revision : null,
        status: 'open',
      }
      try {
        const roundId = (store.readRoom(roomId) ?? room)?.workRound?.id ?? room?.workRound?.id ?? null
        if (roundId !== null) {
          store.appendFacts?.({
            roomId,
            roundId,
            actor: pending.verifier,
            facts: [{ type: 'ncr.opened', idempotencyKey: `ncr:${ncr.id}`, payload: { ncr } }],
          })
        }
      } catch (error) {
        systemNotice({ store, roomId, text: '不合格报告没能落账；重做照常继续。', error, show: false })
      }
      // 返工也走持久队列：先收口旧交接/义务，再把这一拍作为 studio.dispatch 效果写进队列。
      // 队列当场跑一次；失败留在队列，监督面和调度器会重试，不再靠一条内存里的 Promise。
      if (typeof queueWork === 'function') {
        const current = store.readRoom(roomId) ?? room
        const roundId = current.workRound?.id ?? current.activeRoundId ?? null
        const failedObligations = []
        for (const target of relay.targets) {
          const parent = latestDispatchAssignment(store, roomId, pending.stage, target)
          if (parent !== null) closeAssignment(store, parent.id, 'failed')
          const parentObligationId = parent?.context?.obligationId ?? null
          if (typeof parentObligationId === 'string' && parentObligationId !== '') {
            failedObligations.push({
              type: 'obligation.failed',
              idempotencyKey: `obligation:${parentObligationId}:failed:${ncr.id}`,
              payload: { obligationId: parentObligationId, state: 'failed' },
            })
          }
        }
        if (failedObligations.length > 0 && roundId !== null) {
          try {
            store.appendFacts?.({ roomId, roundId, actor: pending.verifier, facts: failedObligations })
          } catch (error) {
            systemNotice({ store, roomId, text: '重做义务没能落账；这一步照常继续。', error, show: false })
          }
        }
        void Promise.resolve(queueWork({
          stageIndex: pending.stage,
          rework: true,
          note,
          only: relay.targets,
          dedupeKey: `studio.dispatch:${roundId}:${pending.stage}:rework:${reworkNote?.id ?? verdictMessage.id}`,
        })).then(queued => {
          if (queued !== true) {
            store.appendMessage(roomId, { kind: 'system', text: '重做已排队；后台会再试。' })
          }
        }).catch(error => {
          systemNotice({ store, roomId, text: '重做没能排队；待处理。', error })
        })
        return true
      }
      const deliveries = relay.targets.map(target => {
        const parent = latestDispatchAssignment(store, roomId, pending.stage, target)
        if (parent !== null) {
          closeAssignment(store, parent.id, 'failed')
        }
        const currentRoom = store.readRoom(roomId) ?? room
        const messages = store.readMessages(roomId)
        // 返工是同一义务的再次履行：关闭旧实例，开一个指回父级的新实例。
        const parentObligationId = parent?.context?.obligationId ?? null
        const obligations = Array.isArray(currentRoom.workRound?.obligations) ? currentRoom.workRound.obligations : []
        const parentObligation = parentObligationId === null
          ? null
          : (obligations.find(item => item?.id === parentObligationId) ?? null)
        const nextObligation = parentObligation === null
          ? null
          : nextObligationAttempt(parentObligation, { reason: 'rework' })
        if (parentObligation !== null || nextObligation !== null) {
          try {
            const roundId = currentRoom.workRound?.id ?? currentRoom.activeRoundId ?? null
            if (roundId !== null) {
              store.appendFacts?.({
                roomId,
                roundId,
                actor: pending.verifier,
                facts: [
                  ...(parentObligation === null ? [] : [{
                    type: 'obligation.failed',
                    idempotencyKey: `obligation:${parentObligation.id}:failed:${ncr.id}`,
                    payload: { obligationId: parentObligation.id, state: 'failed' },
                  }]),
                  ...(nextObligation === null ? [] : [{
                    type: 'obligation.created',
                    idempotencyKey: `obligation:${nextObligation.id}`,
                    payload: { obligation: nextObligation },
                  }]),
                ],
              })
            }
          } catch (error) {
            systemNotice({ store, roomId, text: '重做义务没能落账；这一步照常继续。', error, show: false })
          }
        }
        const obligationId = nextObligation?.id ?? parentObligationId ?? null
        const task = taskPackageOf({
          room: currentRoom,
          memberId: target,
          messages,
          stage,
          stageIndex: pending.stage,
        })
        const workspaceCaps = (() => {
          try { return workspaceOf(currentRoom).capabilities?.() ?? {} } catch { return {} }
        })()
        const prompt = studioWorkerPrompt({
          room: currentRoom,
          messages,
          memberId: target,
          stage,
          task,
          index: pending.stage,
          rework: true,
          note,
          readOnly: false,
          workspace: {
            candidate: workspaceCaps.candidate === true,
            parallel,
            isolation: workspaceCaps.isolation,
          },
          port: currentRoom.ports?.[target],
          environment: currentRoom.workspaceEnv?.[target],
        })
        const viewHash = `sha256:${createHash('sha256').update(prompt).digest('hex')}`
        return handoffTrigger({
          room: currentRoom,
          stage,
          index: pending.stage,
          from: pending.verifier,
          to: target,
          reason: 'rework',
          prompt,
          ...(parallel ? { privateRoom: true } : {}),
          rework: true,
          task,
          context: {
            clauseIds: task.workPackage === null
              ? (Array.isArray(stage?.clauseIds) ? stage.clauseIds : [])
              : (Array.isArray(task.workPackage)
                ? task.workPackage.flatMap(item => item.clauseIds ?? [])
                : (task.workPackage.clauseIds ?? [])),
            viewHash,
            ncrId: ncr.id,
            obligationId,
          },
          parentAssignmentId: parent?.id ?? null,
          beat: { message: String(reworkNote?.id ?? verdictMessage.id) },
          // 新一拍要有自己的 gate-context 和 claimId；旧 claim 不能沿用到返工。
          beforeSend: assignment => {
            const memberPath = currentRoom.worktrees?.[target] ?? currentRoom.repoPath
            if (typeof memberPath !== 'string' || memberPath === '') {
              store.appendEvent(roomId, 'dispatch.context_unwritten', {
                stage: pending.stage,
                memberId: target,
                assignmentId: assignment.id,
                reason: 'no_workspace',
              })
              return
            }
            const claim = {
              files: allowedFilesFor({ room: currentRoom, stage, memberId: target, root: memberPath }) ?? [],
              dispatchId: assignment.id,
            }
            // 写不进去不拦返工：视图本身已经带完整任务；现场留一条可查的记录。
            if (!writeGateContext({ path: memberPath, room: currentRoom, stageIndex: pending.stage, claim, task })) {
              store.appendEvent(roomId, 'dispatch.context_unwritten', {
                stage: pending.stage,
                memberId: target,
                assignmentId: assignment.id,
              })
            }
          },
        }).then(() => target).catch(error => {
          systemNotice({ store, roomId, text: `重做没能交给${memberDisplayName(room, target)}；待处理。`, error })
          return null
        })
      })
      // 换人先落卡：投递失败也要让人看见这一棒交给了谁；同一笔重做只投影一次。
      appendHandoffProjection({
        store,
        roomId,
        room,
        from: pending.verifier,
        targets: relay.targets,
        message: to => handoffText.rework({ names: to.map(target => memberDisplayName(room, target)).join('、@'), stage: stepNumber }),
        meta: {
          stage: pending.stage,
          reason: 'rework',
          dedupeKey: `rework:${pending.stage}:${reworkNote?.id ?? verdictMessage.id}:${relay.targets.join(',')}`,
        },
      })
      void Promise.all(deliveries)
    } else {
      const lead = leadMemberOf(room)?.id
      if (typeof lead === 'string' && lead !== '') {
        // 只有重做预算用完、合并冲突或没有可执行官时才回到规划师/人。
        appendHandoffProjection({
          store,
          roomId,
          room,
          from: pending.verifier,
          targets: [lead],
          message: to => handoffText.plannerDecides({ names: to.map(id => memberDisplayName(room, id)).join('、@'), stage: stepNumber }),
          meta: {
            stage: pending.stage,
            reason: 'decision',
            dedupeKey: `decision:${pending.stage}:${verdictMessage.id}:${lead}`,
          },
        })
        void handoffTrigger({
          room,
          stage,
          index: pending.stage,
          from: pending.verifier,
          to: lead,
          reason: 'decision',
          prompt: [
            `验收员退回了第 ${stepNumber} 步「${stepTitleOf(stageTitle)}」。`,
            `判定：${reason === '' ? '未通过' : sanitizeUntrusted(reason, 300)}`,
            '判定必须先用工具提交，不要在回复里只写结论：',
            '1. 调用 lodge_gate_submit_decision（基座可能显示为 mcp__lodge_gate__submit_decision）。',
            '2. 如果工具列表里没有它，先调用 ToolSearch，查询 "lodge_gate_submit_decision"，再调用它。',
            '3. 只有工具确实不可用时，才按下面的文本格式回复；此时第一行只写「返工」或「交给人」。',
            '返工时写清改什么、怎么算完成；交给人时写清要人拍板什么。',
            '交给人时，在 actionRequired 里用 A. / B. 列出 2–3 个具体选择，每项一句话；用户会直接点。',
            DECISION_JSON_HINT,
            '决定返工时不要 @ 任何人；系统会把要求直接送进该重做的执行官手里。第一行仍只写「返工」。',
            '不要自己改文件，也不要自己验收。',
            INTERNAL_PROMPT_MARKER,
          ].join('\n'),
          parentAssignmentId: reviewAssignment?.id ?? null,
          beat: pending.evidenceId ? { evidence: String(pending.evidenceId) } : { fresh: true },
        }).catch(error => {
          systemNotice({ store, roomId, text: '没能叫醒规划师；稍后会自动再试。', error })
        })
      }
    }
  }

  return true
}

// 复核通过就是进展：暂停中的房间先恢复，否则系统收口会被“房间已暂停”挡住，
// 一条已经通过的判定就永远落不了地。
export const resumePausedForReviewPass = (store, roomId) => {
  const room = store.readRoom(roomId)
  if (room?.state !== ROOM_STATE.paused) return false
  const updated = store.updateRoom(roomId, current => {
    if (current.state !== ROOM_STATE.paused) return null
    current.state = ROOM_STATE.active
    current.idle = false
    current.noProgress = 0
    return { events: [{ type: 'room.resumed', payload: { reason: 'review-passed' } }] }
  })
  return updated !== null
}
