import { evidenceStageOf, evidenceView } from '../../../evidence.js'
// 执行官（worker）回合的落库：证据、写边界、分片、候选提交、送复核。
// 一次回合的收尾规则都在这一个文件里；编排在 turn-capture.js。
import { createHash } from 'node:crypto'
import { memberDisplayName } from '../../../members/labels.js'
import { workSubmissionOf } from '../../../../../shared/gate.js'
import { isOpenAssignment, markSubmitted } from '../../../assignments.js'
import { verdictPassed } from '../../../../../shared/judgment.js'
import { STAGE_STATE } from '../../../../../shared/states.js'
import { dispatchOf } from '../../../assignment-projections.js'
import { isAbsolute, resolve } from 'node:path'
import { isWorkStage, repoPathOf } from './turn-utils.js'
import { isWithin } from '../../../workspace/paths.js'
import { vcsOf, workspaceOf } from './workspace.js'
import { systemNotice } from '../../../notices.js'
import { redactSecrets } from '../../../../../shared/secrets.js'
import { enforceWriteBoundary } from './result.js'
import { decideWorkerDuplicate } from '../plan/result-decision.js'

// 工具入参里的文件只有落在这一回合自己的工作副本里才读：成员的路径输入不是平台路径。
export const artifactOfCall = ({ call, root, files }) => {
  if (typeof root !== 'string' || root === '' || typeof files?.exists !== 'function' || typeof files?.read !== 'function') return null
  let input
  try {
    input = JSON.parse(call?.input ?? '{}')
  } catch {
    return null
  }
  const filePath = input?.file_path
  if (typeof filePath !== 'string' || filePath === '') return null
  const absolute = isAbsolute(filePath) ? resolve(filePath) : resolve(root, filePath)
  if (!isWithin(root, absolute) || !files.exists(absolute)) return null
  const content = files.read(absolute)
  return {
    path: absolute,
    bytes: content.length,
    sha256: createHash('sha256').update(content).digest('hex'),
    content: content.length > 16_384
      ? `${content.subarray(0, 16_384).toString('utf8')}\n…`
      : content.toString('utf8'),
  }
}

export const captureWorkerResult = async (deps) => {
  const {
    store, roomId, emit, files, state, integrator, review, markResultReady,
    room, memberId, turn, turnId, calls, stageIndex, dispatch, parallel,
    assignment, pendingForMember, writeTurn,
  } = deps
  const dispatchNow = dispatch

    const stage = stageIndex

    // 证据卡的事实进房间事件；items 从这里读摘要、证明和改动文件。
    const recordEvidenceFact = (stored, assignmentId = null, assignmentHash = null) => {
      if (stored === null || stored === undefined || typeof stored.id !== 'string') return
      const targetStage = room?.stages?.[stageIndex] ?? null
      store.appendEvent?.(roomId, 'evidence.recorded', {
        id: stored.id,
        stage: stageIndex,
        memberId,
        turnId,
        assignmentId,
        ...(assignmentHash === null ? {} : { assignmentHash }),
        summary: typeof stored.text === 'string' ? stored.text : '',
        proof: stored.meta?.proof ?? null,
        changedFiles: Array.isArray(stored.meta?.changedFiles) ? stored.meta.changedFiles : [],
        contractRevision: targetStage?.contractRevision ?? room?.plan?.contract?.revision ?? null,
        kind: stored.meta?.kind ?? 'result',
      })
    }

    // 同一个回合可能从群聊和成员线程各重放一次：和这位成员在这一步的最后一条证据比，
    // 不看时间窗——事实是“同一段话已经记过”，不是“两分钟内”。
    // 交回只认结构性提交：submit_work 的摘要就是这一步的结果，回复里的文字不是。
    const work = workSubmissionOf(calls)
    const lastByMember = evidenceView(store.readMessages(roomId))
      .latest(message => message.authorId === memberId && evidenceStageOf(message) === stage)
    const capture = decideWorkerDuplicate({
      work,
      turn,
      memberId,
      lastEvidenceText: lastByMember?.text,
      assignmentId: assignment?.id ?? work?.claimId ?? null,
      lastAssignmentId: lastByMember?.meta?.workItemId ?? null,
      lastProof: lastByMember?.meta?.proofSubmission ?? lastByMember?.meta?.proof ?? null,
    })
    if (capture.duplicated) {
      state.capturedTurns.add(turnId)
      writeTurn('duplicate')
      return
    }

    // 成员交回第一个新的证据回合就算有进展：停掉成员自己的计时，后面的长回合交给阶段截止兜底。
    if (assignment !== null && isOpenAssignment(assignment) && assignment.sentAt != null) {
    }

    const artifacts = []
    // 证据里的文件内容只读这位成员自己的工作副本：工具入参里的路径是成员写的，
    // 不能拿它去读别的成员副本、工作区外或软链指向的地方。
    const artifactRoot = repoPathOf(room, memberId)
    for (const call of calls) {
      const artifact = artifactOfCall({ call, root: artifactRoot, files })
      if (artifact === null || artifacts.some(item => item.path === artifact.path)) continue
      artifacts.push(artifact)
    }

    const worked = (turn.toolCalls ?? 0) > 0 || artifacts.length > 0
    const toolSummary = (turn.tools ?? []).map(tool => `${tool.name} ×${tool.count}${tool.failed ? ` (${tool.failed} 失败)` : ''}`)
    const summary = [
      toolSummary.length > 0 ? `工具：${toolSummary.join(' · ')}` : '工具：无',
      `回合：${((turn.durationMs ?? 0) / 1000).toFixed(1)}s`,
    ].join(' · ')
    const evidence = {
      kind: 'evidence',
      authorId: memberId ?? 'worker',
      ts: Date.now(),
      text: redactSecrets(work?.summary || turn.reply || summary),
      meta: {
        kind: 'turn',
        vcs: vcsOf(room),
        stage,
        turnId,
        summary,
        durationMs: turn.durationMs,
        files: artifacts.map(item => item.path.split('/').at(-1)),
        artifacts,
        output: redactSecrets(JSON.stringify({
          tools: turn.tools ?? [],
          toolCalls: turn.toolCalls,
          hookCoverage: turn.hookCoverage,
        }, null, 2)),
        capturedAt: new Date().toISOString(),
        // 结果挂在工作项上：提交、判定和退回都以它为单位，不再靠消息反推。
        ...(assignment === null || assignment === undefined ? {} : { workItemId: assignment.id }),
        ...(assignment?.context?.assignmentHash === undefined
          ? {}
          : { assignmentHash: assignment.context.assignmentHash }),
        ...(work === null ? {} : { submittedFiles: work.files, claimedOutcomes: work.outcomes }),
        ...(work?.proof === undefined ? {} : { proofSubmission: work.proof }),
        // 这一步实际跑在什么边界里：平台自己的事实，随结果一起进证据。
        ...(turn.grant === undefined ? {} : { grant: turn.grant }),
      },
    }

    if (parallel) {
      void integrator.enqueue(async () => {
        const current = store.readRoom(roomId)
        if (current === null) return
        const worktree = current.worktrees?.[memberId]
        // 并行回合也要先过写边界：只在提交候选之前退包外改动，否则两个执行官会把整份交付
        // 各写一遍，合并在同一个文件上撞车（真房第二十二十三轮）。
        const outOfBounds = worktree === undefined ? null : await enforceWriteBoundary({
          store,
          roomId,
          room: current,
          stage: current.stages?.[stage],
          stageIndex: stage,
          memberId,
          repoPath: worktree,
          provider: workspaceOf(current),
          filePort: files,
          // 修复回合的冲突文件随交接下发，这里原样交给边界。
          scope: assignment?.context?.repairScope ?? [],
          emit,
        })
        // 读不到改动：边界已经把人叫停了，这一拍不再提交候选、不进证据。
        if (outOfBounds?.unread === true) return
        let candidate = null
        if (worktree !== undefined && workspaceOf(current).capabilities().candidate === true) {
          try {
            candidate = workspaceOf(current).submit({ path: worktree, source: current.sourceRepo ?? current.repoPath ?? '', turnId, name: current.name })
            if (candidate !== null) store.appendEvent(roomId, 'room.candidate', { stage, turnId, memberId, commit: candidate })
          } catch (error) {
            systemNotice({ store, roomId, text: '这一步没法准备检查；结果由你确认。', error })
          }
        }
        const base = dispatch?.stage === stage && typeof dispatch.base === 'string'
          ? dispatch.base
          : workspaceOf(current).head({ path: current.repoPath })
        const range = worktree === undefined
          ? { diff: '', files: [] }
          : await workspaceOf(current).rangeChanges({ path: worktree, base })
        const head = worktree === undefined ? '' : workspaceOf(current).head({ path: worktree })
        const stored = store.appendMessage(roomId, {
          ...evidence,
          meta: {
            ...evidence.meta,
            repoPath: worktree ?? '',
            branch: current.branches?.[memberId] ?? '',
            head,
            diff: redactSecrets(range.diff),
            manifest: range.manifest ?? [],
            changedFiles: range.files,
            candidate,
            ...(outOfBounds === null ? {} : { outOfBounds }),
          },
        })
        recordEvidenceFact(stored, assignment?.id ?? null, assignment?.context?.assignmentHash ?? null)
        if (assignment !== null) {
          markSubmitted(store, assignment.id, { evidenceIds: [stored.id] })
        }
        writeTurn('evidence', {
          evidenceIds: [stored.id],
          assignmentId: assignment?.id ?? null,
          candidate,
        })
        store.appendEvent(roomId, 'turn.evidence', { stage, turnId, memberId })
        state.recordTurn(artifacts.length > 0 || (turn.toolCalls ?? 0) > 0)

        const done = integrator.settle(memberId, turnId, false)
        if (done !== null) {
          const remaining = done.workers.filter(worker => !done.failed.includes(worker))
          if (remaining.length === 0) {
            systemNotice({ store, roomId, text: '这一步没有可合并的结果；待处理。' })
          } else {
            await integrator.integrate({ ...done, workers: remaining, turnId })
          }
          return
        }
        if (pendingForMember) return
        if (dispatch !== null && dispatch !== undefined && dispatch.stage !== stage) return
        const active = current.stages[stage]
        if (active === undefined || !isWorkStage(active) || active.state !== STAGE_STATE.active) return
        if (review.isBusy()) return
        const latest = [...store.readMessages(roomId)].reverse()
          .find(message => message.kind === 'verdict' && message.meta?.stage === stage)
        if (latest !== undefined && verdictPassed(latest)) return
        // 管线里的单执行官由回合采集 markResultReady 送审；这里只同步状态，不重复写证据。
        await integrator.integrate({
          stageIndex: stage,
          workers: [memberId],
          base: workspaceOf(current).head({ path: current.repoPath }),
          turnId,
          alreadyReviewed: true,
        })
      })
      return
    }

    const storedEvidence = store.appendMessage(roomId, evidence)
    recordEvidenceFact(storedEvidence, assignment?.id ?? null, assignment?.context?.assignmentHash ?? null)
    if (assignment !== null) {
      markSubmitted(store, assignment.id, { evidenceIds: [storedEvidence.id] })
      writeTurn('evidence', {
        evidenceIds: [storedEvidence.id],
        assignmentId: assignment.id,
      })
    }
    store.appendEvent(roomId, 'turn.evidence', { stage, turnId })
    state.recordTurn(artifacts.length > 0 || (turn.toolCalls ?? 0) > 0)

    if (room !== null) {
      const target = room.stages[stage]
      const key = `${stage}:${turnId}`
      if (target?.kind === 'deliverable' && target.state === STAGE_STATE.active && !state.resultRuns.has(key)) {
        state.resultRuns.add(key)
        void markResultReady(room, stage, turnId, worked, turn?.reply ?? '', memberId ?? '', turn?.grant ?? null, {
          scope: assignment?.context?.repairScope ?? [],
          egress: turn?.egress ?? null,
          sources: turn?.sources ?? null,
          submission: work,
        }).catch(error => {
          systemNotice({ store, roomId, text: '这一步的结果没能固定下来；待处理。', error })
        })
      }
    }
}
