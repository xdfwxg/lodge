import { taskPackageOf } from '../../../../../task-package.js'
import { nextDispatchObligation, openObligationOf } from '../../../../../work-obligations.js'
import { ensureCopyAt } from '../../../../../workspace/copies.js'
import { applyProbePatch } from '../../../delivery/probe-patch.js'
import { workspaceOf } from '../../../runtime/workspace.js'
import { writeGateContext } from '../../gate-context.js'
import { existingTestChangesOf, protectedFilesOf, testChangeFingerprintOf } from '../../../../../protected-files.js'
import { LIMITS } from '../../../../../../../shared/judgment.js'
import { verifierShotsOf } from '../../../delivery/previews.js'
import { DEFAULT_VERIFIER_VARIANT, verifierPromptOf } from '../../../acceptance/review-prompts.js'
import { deliveryFactsOf, requiresProofOf } from '../../../acceptance/acceptance.js'
import { artifactSetHashOf } from '../../../checks/receipt.js'
import { memberDisplayName } from '../../../../../members/labels.js'
import { systemNotice } from '../../../../../notices.js'
import { rerunReviewProofs } from './proof-rerun.js'

// 一位验收员在收到复核请求前要准备的一切：义务、复核副本、探针、gate-context、
// 受保护文件、提示词、证明重跑和这一拍的 request 对象。
// 这里不发送、不等待；发送、openWait 和失败记账留在 dispatch。
export const prepareVerifier = async ({
  store,
  roomId,
  room,
  stage,
  stageIndex,
  verifier,
  targets,
  ids,
  blind,
  evidence,
  meta,
  messages,
  acceptance,
  receiptTask,
  selfCheckReceipts,
  shots,
  reviewGuidance,
  reviewWorkspace,
  canRefreshCopy,
  reviewRef,
  memberEnv,
}) => {
  const verifierName = memberDisplayName(room, verifier)
  if (typeof verifierName !== 'string' || verifierName === '') {
    return { ok: false, failure: `${verifier}: 没有成员名字` }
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
      systemNotice({ store, roomId, text: `${verifierName} 的复核没法开始；待处理。`, error })
      return { ok: false, failure: `${verifierName}: 复核副本不可用（${error?.message ?? error}）` }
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
    systemNotice({ store, roomId, text: `${verifierName} 的复核没法开始：受保护文件太多。` })
    return { ok: false, failure: `${verifierName}: 受保护文件超过 ${LIMITS.protectedFiles} 个，无法逐条确认` }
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
  const { proof: reviewProof, receipts: proofReceipts } = await rerunReviewProofs({
    store,
    roomId,
    room,
    verifier,
    evidence,
    meta,
    receiptTask,
    reviewRef,
    requireProof,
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
  return { ok: true, verifierName, task, prompt, request, obligationId: verifyObligationId }
}
