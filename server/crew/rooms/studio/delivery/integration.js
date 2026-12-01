import { evidenceView } from '../../../evidence.js'
import { verifierIds } from '../../../room-members.js'
import { isWorkStage } from '../runtime/turn-utils.js'
import { vcsOf, workspaceOf } from '../runtime/workspace.js'
import { memberDisplayName } from '../../../members/labels.js'
import { systemNotice } from '../../../notices.js'
import { BLOCKED_REASON, STAGE_STATE } from '../../../../../shared/states.js'
import { redactSecrets } from '../../../../../shared/secrets.js'
import { activeDispatchAssignments, transitionAssignment, updateAssignment } from '../../../assignments.js'
import { dispatchOf } from '../../../assignment-projections.js'
import { runProof } from './proof-runner.js'
import { CONFLICT_REPAIR_LIMIT } from './conflict-repair.js'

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
    if (failed) transitionAssignment(store, assignment.id, 'failed', { turnId })
    store.appendEvent(roomId, failed ? 'stage.member_failed' : 'stage.member_done', { stage: assignment.stageIndex, member, turnId })
    const dispatch = dispatchOf(store, roomId, assignment.stageIndex)
    if (dispatch === null || dispatch.pending.length > 0) return null
    return {
      stageIndex: assignment.stageIndex,
      workers: [...dispatch.workers],
      base: dispatch.base,
      failed: [...dispatch.failed],
    }
  }

  const clearBlocked = stageIndex => {
    const updated = store.updateRound(roomId, current => {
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
  const acceptHead = async ({ room, stageIndex, head, workers, base, merged = [], turnId = '', alreadyReviewed = false }) => {
    const integration = room.repoPath
    const stage = room.stages?.[stageIndex]
    if (typeof head !== 'string' || head === '') {
      systemNotice({ store, roomId, text: '合并结果没有留下提交；待处理。' })
      return
    }
    for (const item of activeDispatchAssignments(store, roomId, stageIndex)) {
      updateAssignment(store, item.id, { flags: { ...(item.flags ?? {}), integrated: true } })
    }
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
    if (alreadyReviewed || alreadyAtHead) {
      clearBlocked(stageIndex)
      markProgress()
      return
    }
    let range = { diff: '', files: [] }
    try {
      range = await workspaceOf(room).rangeChanges({ path: integration, base })
    } catch {}
    const names = workers.map(worker => memberDisplayName(room, worker)).join('、')
    // 证明只回答“能不能重跑”：根证明和每个包的分片各自跑一遍，平台不合成入口。
    const proof = await runProof({ room, ref: head })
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
        simulated: false,
        capturedAt: new Date().toISOString(),
      },
    })
    store.appendEvent(roomId, 'room.integration', { stage: stageIndex, head, workers, merged })
    clearBlocked(stageIndex)
    markProgress()
    if (verifierIds(room).length === 0) return
    try {
      await requestReview(stageIndex)
    } catch (error) {
      // 平台自己没把复核发出去：当场把这一步标成等人，别让房间继续显示“进行中”。
      const updated = store.updateRound(roomId, current => {
        if (current.blocked?.stage === stageIndex && current.blocked?.reason === BLOCKED_REASON['review-start']) return null
        current.blocked = { stage: stageIndex, reason: BLOCKED_REASON['review-start'], at: Date.now() }
        return { events: [{ type: 'stage.blocked', payload: { stage: stageIndex, reason: BLOCKED_REASON['review-start'] } }] }
      })
      if (updated !== null) emit?.('room', updated)
      systemNotice({ store, roomId, text: '结果已经合到一起，但没能叫验收员来看；待处理。', error })
    }
  }

  const integrateStage = async ({ stageIndex, workers, base, turnId, failed = [], alreadyReviewed = false }) => {
    const room = store.readRoom(roomId)
    if (room === null) return
    const stage = room.stages[stageIndex]
    if (stage === undefined || !isWorkStage(stage) || stage.state !== STAGE_STATE.active) return
    // 冲突已经挂出来了：等人在重做里拍板，不能让后续回合把冲突自动重试掉。
    if (room.mergeConflict?.stage === stageIndex) return
    const integration = room.repoPath
    if (typeof integration !== 'string' || integration === '') {
      systemNotice({ store, roomId, text: '改动没能合到一起；待处理。' })
      return
    }
    if (workspaceOf(room).capabilities().merge !== true) {
      systemNotice({ store, roomId, text: '这个文件夹没法合并多人改动；检查没有执行。' })
      return
    }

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
        store.appendEvent(roomId, 'stage.merge_conflict', { stage: stageIndex, worker, branch: branch ?? '', files: filesList, attempts: attempts + 1 })
        // 还有次数：派给负责这一包的执行官自己修，平台把集成分支交给他，冲突现场不落回人手里。
        if (repair !== null && attempts < CONFLICT_REPAIR_LIMIT) {
          const updated = store.updateRound(roomId, current => {
            current.stageRepairs = {
              ...(current.stageRepairs ?? {}),
              [stageIndex]: { attempts: attempts + 1, at: Date.now(), worker, files: filesList },
            }
            delete current.mergeConflict
            if (current.blocked?.stage === stageIndex) current.blocked = null
            return { events: [] }
          })
          if (updated === null) return
          store.appendMessage(roomId, {
            kind: 'system',
            text: `第 ${stageIndex + 1} 步合并时 ${name} 的改动和房间里撞了（${files}）；正在让 ${name} 在自己的副本里解决（第 ${attempts + 1} 次）。`,
          })
          emit?.('room', updated)
          try {
            await repair({
              room: updated,
              stage,
              stageIndex,
              worker,
              conflict: { files: filesList, versions: Array.isArray(result.versions) ? result.versions : [], attempts: attempts + 1 },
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
        const updated = store.updateRound(roomId, current => {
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
      const cleared = store.updateRound(roomId, current => {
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
        ? workspaceOf(room).submit({ path: integration, turnId, name: room.name })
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
