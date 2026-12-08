import { blockedEventOf, blockedOf } from '../block.js'
import { applyRoundChange } from '../../../rounds/command.js'
import { evidenceView } from '../../../evidence.js'
import { verifierIds } from '../../../room-members.js'
import { isWorkStage } from '../runtime/turn-utils.js'
import { vcsOf, workspaceOf } from '../runtime/workspace.js'
import { memberDisplayName } from '../../../members/labels.js'
import { systemNotice } from '../../../notices.js'
import { BLOCKED_REASON, STAGE_STATE } from '../../../../../shared/states.js'
import { redactSecrets } from '../../../../../shared/secrets.js'
import { closeAssignment } from '../../../assignments.js'
import { dispatchOf } from '../../../assignment-projections.js'
import { runProofs } from './proof-runner.js'
import {
  decideAcceptHead,
  decideConflictOutcome,
  decideIntegrateStart,
  decideSettleWorker,
} from '../plan/integration-decision.js'

export const createStageIntegrator = ({ store, roomId, emit, markProgress, requestReview, repair = null }) => {
  let chain = Promise.resolve()

  // 合并、集成验收都串行执行，避免多个回合同时动集成 worktree。
  const enqueue = task => {
    chain = chain.then(task).catch(error => {
      // 基座旧了不会自己变好：说清是哪件事、下一步做什么，不再当成临时故障反复重试。
      if (error?.code === 'base-outdated') {
        systemNotice({ store, roomId, text: '这一步合不进去：后台服务比应用旧，缺一项它要用的能力。更新并重启后台服务后，再让它继续。', error })
        return
      }
      systemNotice({ store, roomId, text: '合改动时出了点问题；待处理。', error })
    })
    return chain
  }

  const settleWorker = (member, turnId, failed) => {
    const assignment = store.readAssignments(roomId, { limit: 1000 })
      .filter(item => item.toMemberId === member && ['dispatch', 'rework', 'retry'].includes(item.reason))
      .at(-1)
    if (assignment === undefined) return null
    if (failed) closeAssignment(store, assignment.id, 'failed')
    store.appendEvent(roomId, failed ? 'stage.member_failed' : 'stage.member_done', { stage: assignment.stageIndex, member, turnId })
    return decideSettleWorker({
      assignment,
      dispatch: dispatchOf(store, roomId, assignment.stageIndex),
    })
  }

  const clearBlocked = stageIndex => {
    const updated = applyRoundChange(store, roomId, current => {
      if (current.blocked?.stage !== stageIndex) return null
      current.blocked = null
      return { events: [] }
    })
    if (updated !== null) emit?.('room', updated)
  }

  // 并行结果已经合到一个提交上：把 diff 和文件清单固定成结果证据，再交给验收员。
  // 验收员自己在副本里验证，不需要平台预先跑一条命令。
  // alreadyReviewed：这一次的结果是不是已经由回合采集送去复核了。
  // 由调用方明说，不拿“剩一位执行官”当代理——并行阶段有一位失败时也只剩一位，
  // 而回合采集在并行路径上从不送审，代理会把复核吞掉（2026-11-28 真房停在这一步）。
  // 并行执行官各自在 submit_work 里交了证明；合并后在交付副本上逐条跑。
  const proofSubmissionsOf = ({ stageIndex, workers, room }) => {
    const startedAt = Number(room?.workRound?.startedAt)
    const messages = store.readMessages(roomId).filter(message => (
      !Number.isFinite(startedAt) || message.ts === undefined || message.ts >= startedAt
    ))
    const assignments = typeof store.readAssignments === 'function'
      ? store.readAssignments(roomId, { stage: stageIndex })
      : []
    const assignmentOf = new Map()
    for (const assignment of assignments) assignmentOf.set(assignment.toMemberId, assignment.id)
    return (Array.isArray(workers) ? workers : [])
      .map(worker => {
        // 同一轮里重做时，分配 id 变了；只认当前这一拍交回的证据。
        const assignmentId = assignmentOf.get(worker)
        return [...messages].reverse().find(message => (
          message.kind === 'evidence' &&
          message.authorId === worker &&
          message.meta?.stage === stageIndex &&
          (assignmentId === undefined || message.meta?.workItemId === assignmentId)
        ))?.meta.proofSubmission
      })
      .filter(proof => proof !== undefined)
  }

  const acceptHead = async ({ room, stageIndex, head, workers, base, merged = [], turnId = '', alreadyReviewed = false }) => {
    const integration = room.repoPath
    const stage = room.stages?.[stageIndex]
    // 回合采集已经送过审时不再写第二份证据，否则验收员会收到两次复核请求。
    // 同一个 head 已经有结果时也一样：单执行官的回合采集先落了结果，集成又跑了一遍，
    // 房间里就会出现两条一模一样的“结果好了，请复核”。
    const alreadyAtHead = store.readMessages(roomId).some(message => (
      message.kind === 'evidence' &&
      message.meta?.kind === 'result' &&
      message.meta?.stage === stageIndex &&
      message.meta?.head === head &&
      message.meta?.reviewRequested === true
    ))
    const accepted = decideAcceptHead({
      head,
      alreadyReviewed,
      alreadyAtHead,
      hasVerifier: verifierIds(room).length > 0,
    })
    if (accepted.action === 'missing') {
      systemNotice({ store, roomId, text: '合并结果没有留下提交；待处理。' })
      return
    }
    if (accepted.action === 'skip') {
      clearBlocked(stageIndex)
      markProgress()
      return
    }
    let range = { diff: '', files: [] }
    try {
      range = await workspaceOf(room).rangeChanges({ path: integration, base })
    } catch {}
    const names = workers.map(worker => memberDisplayName(room, worker)).join('、')
    // 证明只回答“能不能重跑”：每条提交的 proof 在合并后的交付副本上跑一遍。
    const proofs = proofSubmissionsOf({ stageIndex, workers, room })
    const proof = proofs.length === 0
      ? { status: 'missing', at: new Date().toISOString(), entry: '' }
      : await runProofs({ room, ref: head, proofs })
    store.appendMessage(roomId, {
      kind: 'evidence',
      authorId: 'system',
      text: `并行结果已合并：${names}。`,
      meta: {
        kind: 'result',
        vcs: vcsOf(room),
        stage: stageIndex,
        diff: redactSecrets(range.diff),
        status: range.files.map(file => `M ${file}`).join('\n'),
        files: range.files,
        manifest: range.manifest ?? [],
        changedFiles: range.files,
        repoPath: integration,
        turnId,
        workers,
        merges: merged,
        head,
        proof,
        ...(proofs.length === 0 ? {} : { proofSubmissions: proofs }),
        simulated: false,
        capturedAt: new Date().toISOString(),
      },
    })
    store.appendEvent(roomId, 'room.integration', { stage: stageIndex, head, workers, merged })
    clearBlocked(stageIndex)
    markProgress()
    if (!accepted.review) return
    try {
      await requestReview(stageIndex)
    } catch (error) {
      // 平台自己没把复核发出去：当场把这一步标成等人，别让房间继续显示“进行中”。
      const updated = applyRoundChange(store, roomId, current => {
        if (current.blocked?.stage === stageIndex && current.blocked?.reason === BLOCKED_REASON['review-start']) return null
        current.blocked = blockedOf({ stage: stageIndex, reason: BLOCKED_REASON['review-start'], at: Date.now() })
        return { events: [blockedEventOf({ stage: stageIndex, reason: BLOCKED_REASON['review-start'] })] }
      })
      if (updated !== null) emit?.('room', updated)
      systemNotice({ store, roomId, text: '结果已经合到一起，但没能叫验收员来看；待处理。', error })
    }
  }

  const integrateStage = async ({ stageIndex, workers, base, turnId, failed = [], alreadyReviewed = false }) => {
    const room = store.readRoom(roomId)
    if (room === null) return
    const stage = room.stages[stageIndex]
    // 冲突已经挂出来了：等人在重做里拍板，不能让后续回合把冲突自动重试掉。
    const start = decideIntegrateStart({
      workStage: stage !== undefined && isWorkStage(stage),
      stageState: stage?.state,
      stageIndex,
      mergeConflictStage: room.mergeConflict?.stage ?? null,
      repoPath: room.repoPath,
      mergeCapable: workspaceOf(room).capabilities().merge === true,
    })
    if (start.action === 'silent') return
    if (start.action === 'skip') {
      systemNotice({
        store,
        roomId,
        text: start.reason === 'no-repo'
          ? '改动没能合到一起；待处理。'
          : '这个文件夹没法合并多人改动；检查没有执行。',
      })
      return
    }
    const integration = room.repoPath

    const merged = []
    for (const worker of workers) {
      const branch = room.branches?.[worker]
      const source = room.worktrees?.[worker]
      if ((typeof branch !== 'string' || branch === '') && (typeof source !== 'string' || source === '')) continue
      const result = workspaceOf(room).integrate({
        path: integration,
        branch: branch ?? '',
        source,
        // 非 git 复制合并要用阶段起点的清单做三方合并，删除才会传播。
        base: Array.isArray(room.stageBaseManifests?.[stageIndex])
          ? room.stageBaseManifests[stageIndex]
          : null,
        // 冲突不留在集成目录里：修复回合在成员自己的副本里进行，下一次合并要从干净状态开始。
        keepConflict: false,
      })
      if (!result.ok) {
        const name = memberDisplayName(room, worker)
        const label = typeof branch === 'string' && branch !== '' ? branch : '工作副本'
        const files = result.files.length > 0 ? result.files.join('、') : '未知文件'
        const filesList = Array.isArray(result.files) ? result.files : []
        const attempts = Number(room.stageRepairs?.[stageIndex]?.attempts) || 0
        const outcome = decideConflictOutcome({ attempts, repairAvailable: repair !== null })
        store.appendEvent(roomId, 'stage.merge_conflict', { stage: stageIndex, worker, branch: branch ?? '', files: filesList, attempts: outcome.attempt })
        // 还有次数：派给负责这一包的执行官自己修，平台把集成分支交给他，冲突现场不落回人手里。
        if (outcome.action === 'repair') {
          const updated = applyRoundChange(store, roomId, current => {
            current.stageRepairs = {
              ...(current.stageRepairs ?? {}),
              [stageIndex]: { attempts: outcome.attempt, at: Date.now(), worker, files: filesList },
            }
            delete current.mergeConflict
            if (current.blocked?.stage === stageIndex) current.blocked = null
            return { events: [] }
          })
          if (updated === null) return
          store.appendMessage(roomId, {
            kind: 'system',
            text: `第 ${stageIndex + 1} 步合并时 ${name} 的改动和房间里撞了（${files}）；正在让 ${name} 在自己的副本里解决（第 ${outcome.attempt} 次）。`,
          })
          emit?.('room', updated)
          try {
            await repair({
              room: updated,
              stage,
              stageIndex,
              worker,
              conflict: { files: filesList, versions: Array.isArray(result.versions) ? result.versions : [], attempts: outcome.attempt },
            })
          } catch (error) {
            store.appendMessage(roomId, { kind: 'system', text: `没能把冲突交给 ${name} 处理；待处理。` })
            store.appendEvent(roomId, 'stage.merge_repair_failed', { stage: stageIndex, worker, error: String(error?.message ?? error) })
          }
          return
        }
        // 次数用完：只留一个选择，不再让人打开文件夹。
        store.appendMessage(roomId, {
          kind: 'system',
          text: `${name} 的 ${label} 和房间里的文件冲突（${files}），自动解决没有成功。可以再试一次，或先停下这一步。`,
        })
        const updated = applyRoundChange(store, roomId, current => {
          const conflict = {
            stage: stageIndex,
            worker,
            branch,
            files: filesList,
            versions: Array.isArray(result.versions) ? result.versions : [],
            path: integration,
            attempts,
          }
          current.mergeConflict = conflict
          if (current.blocked?.stage === stageIndex) current.blocked = null
          return { events: [] }
        })
        if (updated !== null) emit?.('room', updated)
        return
      }
      merged.push({ worker, branch })
    }

    if (room.stageRepairs?.[stageIndex] !== undefined) {
      const cleared = applyRoundChange(store, roomId, current => {
        if (current.stageRepairs === undefined) return null
        delete current.stageRepairs[stageIndex]
        return { events: [] }
      })
      if (cleared !== null) emit?.('room', cleared)
    }
    // 合并结果先落成候选提交：验收副本必须能看见两份改动，不能只 checkout 到旧 HEAD。
    let candidate = null
    try {
      candidate = workspaceOf(room).capabilities().candidate === true
        ? workspaceOf(room).submit({ path: integration, source: room.sourceRepo ?? room.repoPath ?? '', turnId, name: room.name })
        : null
    } catch (error) {
      systemNotice({ store, roomId, text: '合改动时没能留下结果；待处理。', error })
      return
    }
    const head = candidate ?? workspaceOf(room).head({ path: integration })
    await acceptHead({ room, stage, stageIndex, head, workers, base, merged, turnId, alreadyReviewed })
  }

  // 人解决完冲突后，直接用当前集成分支的 HEAD 验收，不再重新合并 worker 分支。
  const resolveStage = async stageIndex => {
    const room = store.readRoom(roomId)
    const stage = room?.stages?.[stageIndex]
    if (room === null || stage === undefined || stage.state !== STAGE_STATE.active) return
    const integration = room.repoPath
    const head = typeof workspaceOf(room).head === 'function'
      ? workspaceOf(room).head({ path: integration })
      : null
    const dispatch = dispatchOf(store, roomId, stageIndex)
    await acceptHead({
      room,
      stage,
      stageIndex,
      head,
      workers: dispatch?.workers ?? [],
      base: dispatch?.base,
      merged: [],
    })
  }

  return { enqueue, settle: settleWorker, integrate: integrateStage, resolve: resolveStage }
}
