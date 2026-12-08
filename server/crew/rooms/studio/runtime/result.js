import { blockedEventOf, blockedOf } from '../block.js'
import { evidenceView } from '../../../evidence.js'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { systemNotice } from '../../../notices.js'
import { appendFriction, frictionEntry, FRICTION_KIND } from '../../../friction.js'
import { verifierIds } from '../../../room-members.js'
import { latestDispatchAssignment } from '../../../assignments.js'
import { repoPathOf } from './turn-utils.js'
import { workspaceOf } from './workspace.js'
import { runProof } from '../delivery/proof-runner.js'
import { proofSummaryOf, recordProofReceipts } from '../checks/proof-receipts.js'
import { addedFilesOf, allowedFilesFor, filesOutsidePackage, grantsOf, reservedFilesFor, withGrants } from '../delivery/write-boundary.js'
import { missingSubmittedFilesOf } from '../delivery/missing-files.js'
import { proofCommandsOf } from '../../../../../shared/proof.js'
import { reworkFloor } from '../../../../../shared/attempt.js'
import { BLOCKED_REASON } from '../../../../../shared/states.js'
import { decideResultReview, decideSelfCheckRetry } from '../plan/result-decision.js'
import { roundGateOf } from '../round-gate.js'
import { COMMAND_BY } from '../../../../../shared/studio-commands.js'
import { WAIT_KIND, closeWait, closeWaitsOfKind } from '../../../waits.js'
import { applyRoundChange } from '../../../rounds/command.js'

// 执行官交回一步的结果：平台只负责把候选提交、diff 和文件清单固定下来，
// 再把结果交给验收员。怎么验证、验什么，由验收员按房间目标自己决定。
const changedSinceManifest = (before, current) => {
  const old = new Map((Array.isArray(before) ? before : []).map(item => [item.path, item.sha256]))
  const now = new Map((Array.isArray(current) ? current : []).map(item => [item.path, item.sha256]))
  const changed = []
  for (const [path, sha] of now) {
    if (old.get(path) !== sha) changed.push(path)
  }
  for (const path of old.keys()) {
    if (!now.has(path)) changed.push(path)
  }
  return [...new Set(changed)]
}

// 写边界的唯一入口：回合结束后把工作包之外的改动退回去，并留下一条房间消息。
// 单人和并行都用这一份——并行经理以前漏掉了这一步，两个执行官各自写出了整份交付。
export const enforceWriteBoundary = async ({ store, roomId, room, stage, stageIndex, memberId, repoPath, provider, filePort, scope = [], emit = null }) => {
  if (repoPath === null || repoPath === undefined || repoPath === '') return null
  // 执行官在回合里当场申请过的文件，和包一样算数：放行只有一份，记在轮次上。
  const allowed = withGrants(
    allowedFilesFor({ room, stage, memberId, root: repoPath, scope }),
    grantsOf({ room, stageIndex, memberId }),
  )
  if (allowed === null) return null
  // 别的包认领的文件：辅助目录放行也不能碰，否则两个分支会在同一路径上撞车。
  const reserved = reservedFilesFor({ room, stage, memberId, root: repoPath, scope })
  if (provider.capabilities().vcs === 'git' && typeof provider.revertPaths === 'function') {
    let dirty = { files: [], status: '' }
    try {
      dirty = await provider.changes({ path: repoPath })
    } catch {}
    if (dirty?.unread === true) {
      // 读不到改动就无法判断有没有越界：不猜、不放行，这一步先不算完成。
      systemNotice({ store, roomId, text: '读不到工作副本里的改动；这一步先不算完成，稍后再试。', show: true })
      const blocked = applyRoundChange(store, roomId, current => {
        current.blocked = blockedOf({ stage: stageIndex, reason: BLOCKED_REASON.boundary, source: 'unread', at: Date.now() })
        return { events: [blockedEventOf({ stage: stageIndex, reason: 'boundary', source: 'unread' })] }
      })
      if (blocked !== null) emit?.('room', blocked)
      return { files: [], reverted: [], unread: true }
    }
    const outside = filesOutsidePackage({
      files: dirty.files ?? [],
      allowed,
      added: addedFilesOf(dirty.status),
      reserved,
    })
    if (outside.length === 0) return null
    const reverted = provider.revertPaths({ path: repoPath, files: outside })
    const outOfBounds = {
      files: outside.slice(0, 50),
      reverted: Array.isArray(reverted.reverted) ? reverted.reverted.slice(0, 50) : [],
    }
    store.appendMessage(roomId, {
      kind: 'system',
      text: outOfBounds.reverted.length > 0
        ? `这一步改了这一步之外的文件，已退回：${outOfBounds.files.slice(0, 5).join('、')}。`
        : `这一步改了这一步之外的文件：${outOfBounds.files.slice(0, 5).join('、')}；没有退回，请验收时核对。`,
    })
    return outOfBounds
  }
  if (provider.capabilities().vcs !== 'git' && typeof provider.manifest === 'function' &&
    Array.isArray(room.stageBaseManifests?.[stageIndex])) {
    // 非 git 工作区没有可回退的版本：用阶段起点的文件清单算包外改动，交给门禁拦。
    let current = []
    try {
      current = provider.manifest({ path: repoPath })
    } catch {}
    const base = room.stageBaseManifests[stageIndex]
    const outside = filesOutsidePackage({
      files: changedSinceManifest(base, current),
      allowed,
      added: current.map(file => file.path).filter(path => !base.some(old => old.path === path)),
      reserved,
    })
    if (outside.length === 0) return null
    store.appendMessage(roomId, {
      kind: 'system',
      text: `这一步改了这一步之外的文件：${outside.slice(0, 5).join('、')}；这个工作区不能自动退回，验收前要处理。`,
    })
    return { files: outside.slice(0, 50), reverted: [] }
  }
  return null
}

export const createResultMarker = ({ store, roomId, emit = null, review, markProgress, filePort, retryStage = null }) => {
  const seen = new Set()

  const collect = async (room, repoPath, stageIndex, candidate, head, baseline) => {
    if (repoPath === null) return { files: [], diff: '', status: '', added: [] }
    const provider = workspaceOf(room)
    let files = []
    let diff = ''
    let status = ''
    let added = []
    try {
      const dirty = await provider.changes({ path: repoPath })
      // 读不到工作区不是“没有改动”：把它当成空交付会写出一份假的干净结果。
      if (dirty?.unread === true) return { files: [], diff: '', status: '', added: [], unread: true }
      files = dirty.files ?? []
      diff = dirty.diff ?? ''
      status = dirty.status ?? ''
      added = addedFilesOf(status)
    } catch {}
    if (files.length === 0 && baseline !== null && typeof provider.rangeChanges === 'function') {
      try {
        const range = await provider.rangeChanges({ path: repoPath, base: baseline })
        files = range.files ?? []
        diff = range.diff ?? ''
        // 执行官自己 commit 过时工作树是干净的，status 为空；新文件只能从提交区间认。
        if (added.length === 0 && Array.isArray(range.added)) added = range.added
      } catch {}
    }
    if (files.length === 0 && typeof provider.filesInCommit === 'function') {
      const commit = candidate ?? (head !== baseline ? head : null)
      if (typeof commit === 'string' && commit !== '') files = provider.filesInCommit({ path: repoPath, commit }) ?? []
    }
    return { files, diff, status, added }
  }

  const markResultReady = async (room, stageIndex, turnId, worked, resultText = '', memberId = '', grant = null, { scope = [], egress = null, sources = null, submission = null } = {}) => {
    // 交回也要先过转移门：阶段已经不在等、轮次已经结束的迟到结果不落库，也不送去复核。
    const gate = roundGateOf({ room, action: 'work.submit', stageIndex, by: COMMAND_BY.SYSTEM })
    if (gate.ok !== true) return
    // 被写/读边界拦停的回合不算交付结果：平台没有接受它，也不能把它送去复核。
    if (room.blocked?.stage === stageIndex
      && (room.blocked.reason === 'boundary' || room.blocked.reason === 'read-boundary')) return
    const key = `${stageIndex}:${turnId}`
    if (seen.has(key)) return
    seen.add(key)
    // 执行官交回了结果：派活等待结束（之后是写边界、候选和复核，不再等这个回合）。
    if (memberId !== '') {
      closeWait({ store, roomId, kind: WAIT_KIND.dispatch, stage: stageIndex, owner: memberId, reason: 'submitted' })
    } else {
      closeWaitsOfKind({ store, roomId, kind: WAIT_KIND.dispatch, stage: stageIndex, reason: 'submitted' })
    }
    const provider = workspaceOf(room)
    const repoPath = repoPathOf(room, memberId)
    const stage = room.stages?.[stageIndex] ?? null
    // 回合结束后先退回工作包之外的改动，再做候选提交：越界内容不能混进这次交付。
    const outOfBounds = await enforceWriteBoundary({ store, roomId, room, stage, stageIndex, memberId, repoPath, provider, filePort, scope, emit })
    // 读不到改动：边界已经把人叫停了，这里也不能继续把“结果已经好了”送去复核。
    if (outOfBounds?.unread === true) return
    if (Array.isArray(outOfBounds) && outOfBounds.length > 0) {
      // 写边界也被记进摩擦账本：谁、哪一步、改了哪些包外的文件。
      applyRoundChange(store, roomId, current => {
        current.frictions = appendFriction(current.frictions, frictionEntry({
          stage: stageIndex,
          memberId: memberId ?? '',
          kind: FRICTION_KIND.writeBoundary,
          detail: outOfBounds.join('、'),
        }))
        return { events: [] }
      })
    }
    let candidate = null
    try {
      if (repoPath !== null && provider.capabilities().candidate === true) {
        candidate = provider.submit({ path: repoPath, source: room.sourceRepo ?? room.repoPath ?? '', turnId, name: room.name })
        if (candidate !== null) store.appendEvent(roomId, 'room.candidate', { stage: stageIndex, turnId, commit: candidate })
      }
    } catch (error) {
      systemNotice({ store, roomId, text: '这一步的结果没能固定下来；待处理。', error })
      // 结果没固定住就没有可复核的那一份：送审只会让验收员看到空副本，再白退一轮。
      // 停在可读的原因上，等重试或退回；这一步不记录结果、也不发起复核。
      applyRoundChange(store, roomId, current => {
        if (!Array.isArray(current.stages) || current.stages[stageIndex] === undefined) return null
        // 补交回合没交回是更具体的原因；不要被通用的“结果没固定”盖掉。
        if (current.blocked?.stage === stageIndex && current.blocked?.reason === BLOCKED_REASON['proof-supplement']) return null
        current.blocked = blockedOf({ stage: stageIndex, reason: BLOCKED_REASON.unfixed, memberId, at: Date.now() })
        return { events: [blockedEventOf({ stage: stageIndex, reason: BLOCKED_REASON.unfixed })] }
      })
      return
    }
    let head = null
    if (repoPath !== null && typeof provider.head === 'function') {
      try {
        head = provider.head({ path: repoPath })
      } catch (error) {
        // 工作副本被删/移走时，git 会直接抛；不能让它把 Lodge 进程带走。
        systemNotice({ store, roomId, text: '这一步的工作副本不见了；房间先停在这里，检查工作区后再继续。', error })
        return
      }
    }
    const acceptedRef = candidate ?? head
    const baseline = room.stageBases?.[stageIndex] ?? room.startHead ?? null
    const collected = await collect(room, repoPath, stageIndex, candidate, head, baseline)
    if (collected.unread === true) {
      // 工作区读不出来：没有可信的交付事实，不能写“结果已经好了”送去复核。
      systemNotice({ store, roomId, text: '这一步的改动没能读出来；先确认工作副本，再继续。' })
      applyRoundChange(store, roomId, current => {
        if (!Array.isArray(current.stages) || current.stages[stageIndex] === undefined) return null
        if (current.blocked?.stage === stageIndex && current.blocked?.reason === BLOCKED_REASON['proof-supplement']) return null
        if (current.blocked?.stage === stageIndex && current.blocked?.reason === BLOCKED_REASON.unfixed) return null
        current.blocked = blockedOf({ stage: stageIndex, reason: BLOCKED_REASON.unfixed, memberId, at: Date.now() })
        return { events: [blockedEventOf({ stage: stageIndex, reason: BLOCKED_REASON.unfixed })] }
      })
      return
    }
    const { files, diff, status, added } = collected
    // 执行官自己 commit 过时，工作区是干净的；写边界只看脏文件会被绕开。
    // 这里按“候选/HEAD 对基线”的改动再核一次，包外的照样记成事实，交给验收拦。
    let committedOutOfBounds = null
    const allowedCommitted = withGrants(
      allowedFilesFor({ room, stage, memberId, root: repoPath, scope }),
      grantsOf({ room, stageIndex, memberId }),
    )
    if (allowedCommitted !== null && files.length > 0) {
      const outsideCommitted = filesOutsidePackage({
        files,
        allowed: allowedCommitted,
        added,
        reserved: reservedFilesFor({ room, stage, memberId, root: repoPath, scope }),
      })
      if (outsideCommitted.length > 0) {
        committedOutOfBounds = { files: outsideCommitted.slice(0, 50), reverted: [] }
        store.appendMessage(roomId, {
          kind: 'system',
          text: `提交里包含工作包之外的改动：${outsideCommitted.slice(0, 5).join('、')}；先把它们退回，再交回。`,
        })
      }
    }
    // 包外改动没有全部退回时，结果不能进复核：验收员可能判 PASS，平台收口再拒绝，
    // 房间就停在一张没有动作的签收卡上。先交回执行官退回；再犯就停成一个明确的停因。
    const boundaryFiles = [...new Set([
      ...(Array.isArray(outOfBounds?.files) ? outOfBounds.files : []),
      ...(committedOutOfBounds === null ? [] : committedOutOfBounds.files),
    ])]
    const revertedFiles = new Set(Array.isArray(outOfBounds?.reverted) ? outOfBounds.reverted : [])
    const unresolvedBoundary = boundaryFiles.filter(file => !revertedFiles.has(file))
    if (unresolvedBoundary.length > 0) {
      const retryKey = `${stageIndex}:${reworkFloor(store.readMessages(roomId), stageIndex)}`
      const usedRetry = Number(room.boundaryRetries?.[retryKey] ?? 0)
      const retryNote = [
        `提交里有工作包之外的改动：${unresolvedBoundary.join('、')}。`,
        '先把这些文件退回（保持工作包内的交付不变），再重新调用 lodge_gate_submit_work；不要把它们算进交付。',
      ].join('')
      if (typeof retryStage === 'function' && usedRetry < 1) {
        applyRoundChange(store, roomId, current => {
          current.boundaryRetries = {
            ...(current.boundaryRetries ?? {}),
            [retryKey]: usedRetry + 1,
          }
          return { events: [{ type: 'stage.boundary_retry', payload: { stage: stageIndex, files: unresolvedBoundary.slice(0, 10) } }] }
        })
        const notice = store.appendMessage(roomId, {
          kind: 'system',
          text: `提交里有工作包之外的改动：${unresolvedBoundary.slice(0, 5).join('、')}；已经交回执行官先退回，再重新交回。`,
        })
        try {
          await retryStage(store.readRoom(roomId) ?? room, stageIndex, {
            only: [memberId],
            rework: false,
            retry: true,
            note: retryNote,
            beat: { message: notice.id },
          })
          return
        } catch (error) {
          systemNotice({ store, roomId, text: '越界改动没能交回执行官；房间先停在这里。', error })
        }
      }
      store.appendMessage(roomId, {
        kind: 'system',
        text: `提交里仍有工作包之外的改动：${unresolvedBoundary.slice(0, 5).join('、')}；房间停在这里，等重做或放行。`,
      })
      applyRoundChange(store, roomId, current => {
        current.blocked = blockedOf({
          stage: stageIndex,
          reason: BLOCKED_REASON.boundary,
          source: 'out-of-bounds',
          files: unresolvedBoundary.slice(0, 10),
          at: Date.now(),
        })
        return { events: [blockedEventOf({ stage: stageIndex, reason: BLOCKED_REASON.boundary, source: 'out-of-bounds' })] }
      })
      return
    }
    const missingSubmittedFiles = missingSubmittedFilesOf({
      submitted: submission?.files,
      commands: proofCommandsOf(submission?.proof),
      files,
    })
    // 复现包要能核对“交回来的就是这份内容”：每个交付文件一个内容指纹。
    // 读不到、太大或超过上限都要记下来，不能悄悄少一个——否则复现包假装自己齐全。
    const outputs = []
    const outputsSkipped = []
    const OUTPUT_LIMIT = 200
    const fileList = [...new Set(Array.isArray(files) ? files : [])]
    const outputsOmitted = repoPath === null ? 0 : Math.max(0, fileList.length - OUTPUT_LIMIT)
    if (repoPath !== null) {
      for (const file of fileList.slice(0, OUTPUT_LIMIT)) {
        let content
        try {
          content = filePort.read(join(repoPath, file))
        } catch {
          outputsSkipped.push({ path: file, reason: 'unreadable' })
          continue
        }
        if (!Buffer.isBuffer(content) || content.length > 8 * 1024 * 1024) {
          outputsSkipped.push({ path: file, reason: 'too-large' })
          continue
        }
        outputs.push({ path: file, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') })
      }
    }
    // 交回之后先由平台自己跑一遍证明：红了就不再往验收员那里送，直接把失败输出交回执行官。
    // 这是从 Claude Code / Codex 借的循环——测试红了立刻回灌，而不是下一轮再从活。
    const messages = store.readMessages(roomId)
    const floor = reworkFloor(messages, stageIndex)
    // 交付自带的证明由平台跑，不靠执行方或验收员复述；同时在阶段起点跑一次，
    // 行为要变的步骤如果在旧版本也绿，这条证明就没有绑定这次改动。
    // 证明只回答“能不能重跑”，不对账契约要求；要求覆盖由验收员的复核负责。
    const assignment = latestDispatchAssignment(store, roomId, stageIndex, memberId)
    const proofRun = await runProof({
      room: { ...room, repoPath },
      ref: acceptedRef,
      baseRef: baseline,
      behavior: stage?.behavior === 'preserve' ? 'preserve' : 'change',
      proof: submission?.proof ?? null,
    })

    // 自检失败先交回执行官一次：同一拍、同一阶段只回灌一次，用完才进入复核或停下。
    const selfCheck = decideSelfCheckRetry({
      room,
      proofRun,
      memberId,
      stageIndex,
      floor,
      retryAvailable: typeof retryStage === 'function',
    })
    if (selfCheck.action === 'retry') {
      applyRoundChange(store, roomId, current => {
        current.selfCheckRetries = {
          ...(current.selfCheckRetries ?? {}),
          [selfCheck.key]: (current.selfCheckRetries?.[selfCheck.key] ?? 0) + 1,
        }
        return { events: [{ type: 'stage.self_check', payload: { stage: stageIndex, memberId, status: selfCheck.status } }] }
      })
      const notice = store.appendMessage(roomId, {
        kind: 'system',
        text: selfCheck.noticeText,
        meta: { kind: 'self_check', stage: stageIndex, command: selfCheck.command, exit: selfCheck.exit },
      })
      // 自检失败还没有证据 id：用交付 ref 留收据，别让这次平台执行变成无主事实。
      try {
        recordProofReceipts({
          store,
          roomId,
          taskContentHash: assignment?.context?.taskContentHash ?? null,
          deliveryId: null,
          deliveryRef: typeof candidate === 'string' && candidate !== '' ? candidate : acceptedRef,
          grant,
          proof: proofRun,
          phase: 'self-check',
          artifacts: outputs,
        })
      } catch (error) {
        systemNotice({ store, roomId, text: '检查收据没能落账；自检结果照常交回。', error, show: false })
      }
      try {
        await retryStage(store.readRoom(roomId), stageIndex, {
          only: [memberId],
          rework: false,
          retry: true,
          note: selfCheck.note,
          beat: { message: notice.id },
        })
        return
      } catch (error) {
        // 交不回去就按原路送复核，不能把这一份结果吞掉。
        systemNotice({ store, roomId, text: '自检失败后没能把活交回执行官；待处理。', error })
      }
    }
    // 同一 HEAD 上没有新结果时不重复送审；重做后的同一结果仍要重新送审。
    const prior = evidenceView(messages).resultForStage(stageIndex)
    const resend = decideResultReview({
      messages,
      events: typeof store.readEvents === 'function' ? store.readEvents(roomId, 5000) : [],
      stageIndex,
      floor,
      prior,
      worked,
      acceptedRef,
    })
    if (!resend.send) return

    const parallel = room.orchestration === 'parallel' ||
      (Array.isArray(stage?.assignees) && stage.assignees.length > 1)
    const hasVerifier = verifierIds(room).length > 0
    // 证据必须能回答“哪次派发、哪版合同、哪份视图、什么起点”：这些不是消息顺序能补的。
    const evidenceLinks = {
      assignmentId: assignment?.id ?? null,
      assignmentHash: assignment?.context?.assignmentHash ?? null,
      obligationId: assignment?.context?.obligationId ?? null,
      viewHash: assignment?.context?.viewHash ?? null,
      contractRevision: Number.isInteger(room.plan?.contract?.revision) ? room.plan.contract.revision : null,
      planRevision: Number.isInteger(room.planRevision) ? room.planRevision : null,
      baseline: room.baseline ?? null,
    }
    const evidenceMessage = store.appendMessage(roomId, {
      kind: 'evidence',
      authorId: 'system',
      text: hasVerifier ? '结果已经好了。' : '结果已经好了。',
      meta: {
        kind: 'result',
        stage: stageIndex,
        turnId,
        ...evidenceLinks,
        candidate,
        head: typeof acceptedRef === 'string' && acceptedRef !== '' ? acceptedRef : null,
        files,
        changedFiles: files,
        diff,
        status,
        // 证据只留判定摘要；完整执行事实在 check.receipt。
        proof: proofSummaryOf(proofRun),
        ...(submission?.proof === undefined ? {} : { proofSubmission: submission.proof }),
        // 检查来自执行官交回的 proof（平台跑），不是 proof 文件；复核与未覆盖判断都读这一份。
        ...(Array.isArray(proofRun.outcomeChecks) && proofRun.outcomeChecks.length > 0 ? { checks: proofRun.outcomeChecks } : {}),
        ...(missingSubmittedFiles.length === 0 ? {} : { missingSubmittedFiles }),
        ...(outOfBounds === null && committedOutOfBounds === null
          ? {}
          : {
            outOfBounds: {
              files: [...new Set([...(outOfBounds?.files ?? []), ...(committedOutOfBounds?.files ?? [])])].slice(0, 50),
              reverted: Array.isArray(outOfBounds?.reverted) ? outOfBounds.reverted.slice(0, 50) : [],
            },
          }),
        ...(typeof resultText === 'string' && resultText.trim() !== '' ? { resultText: resultText.slice(0, 4000) } : {}),
        repoPath,
        simulated: false,
        capturedAt: new Date().toISOString(),
        // 这份结果是不是已经由平台送审：并行路径不送，等合并后再统一送。
        reviewRequested: !parallel && hasVerifier,
        // 这一回合实际去过的远程主机（平台事实）：复现包拿它对账“声明 vs 实际”。
        ...(Array.isArray(egress) && egress.length > 0 ? { egress } : {}),
        // 这一回合实际加载的技能/MCP 指纹：复现包拿它说清“用的是哪一版”。
        ...(sources === null || sources === undefined ? {} : { sources }),
        // 这一步实际跑在什么边界里：平台自己的事实，复核员看得到。
        ...(grant === null || grant === undefined ? {} : { grant }),
        // 交付内容的指纹：复现包按它对账“拿到的就是当时交的”。
        ...(outputs.length === 0 ? {} : { outputs }),
        ...(outputsSkipped.length === 0 ? {} : { outputsSkipped }),
        ...(outputsOmitted === 0 ? {} : { outputsOmitted }),
      },
    })
    // 证明自检也是平台检查：证据落库后补收据，deliveryId 就是这条结果。
    try {
      recordProofReceipts({
        store,
        roomId,
        taskContentHash: assignment?.context?.taskContentHash ?? null,
        deliveryId: evidenceMessage?.id ?? null,
        deliveryRef: typeof candidate === 'string' && candidate !== '' ? candidate : acceptedRef,
        grant,
        proof: proofRun,
        phase: 'self-check',
        artifacts: outputs,
      })
    } catch (error) {
      systemNotice({ store, roomId, text: '检查收据没能落账；结果照常继续。', error, show: false })
    }
    markProgress()
    // 并行时每个执行官只交自己那一份；等合并后的集成证据再统一复核，避免半成品先送审。
    if (!hasVerifier || parallel) return
    try {
      await review.request(stageIndex, resend.recheck ? { recheck: true } : {})
    } catch (error) {
      // 复核没发出去：证据不能记成“已经送审”，否则同一份结果不会再叫验收员。
      try {
        store.upsertMessage({
          ...evidenceMessage,
          meta: { ...evidenceMessage.meta, reviewRequested: false, reviewFailed: true },
        })
      } catch {}
      // 平台自己没把复核发出去：当场把这一步标成等人，别让房间继续显示“进行中”。
      applyRoundChange(store, roomId, current => {
        if (current.blocked?.stage === stageIndex && current.blocked?.reason === BLOCKED_REASON['review-start']) return null
        current.blocked = blockedOf({ stage: stageIndex, reason: BLOCKED_REASON['review-start'], at: Date.now() })
        return { events: [blockedEventOf({ stage: stageIndex, reason: BLOCKED_REASON['review-start'] })] }
      })
      systemNotice({ store, roomId, text: '结果已经好了，但没能叫验收员来看；待处理。', error })
    }
  }

  return { markResultReady }
}
