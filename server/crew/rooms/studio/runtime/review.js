import { runCheck } from '../checks/runner.js'
import { closeAssignment, isOpenAssignment } from '../../../assignments.js'
import { createReviewSession } from './review/session.js'
import { startReview } from './review/request.js'
import { consumeVerdict } from './review/verdict.js'
import { deliverSystem } from '../../../system-delivery.js'
import { systemNotice } from '../../../notices.js'
import { ensureCopyAt } from '../../../workspace/copies.js'
import { workspaceOf } from './workspace.js'

// 验收员每一回合都从候选提交重新开始：上一回合里它自己跑的反例/探索可能改过文件，
// 不能让下一回合把那些改动当成交付来判。回合开始前把副本重置到这一拍复核的候选提交。
export const refreshVerifierCopy = ({ store, roomId, verifier, evidenceId, workspace = null }) => {
  const room = store.readRoom(roomId)
  if (room === null) return false
  const path = room.worktrees?.[verifier]
  if (typeof path !== 'string' || path === '') return false
  const evidence = (store.readMessages(roomId) ?? []).find(message => message?.id === evidenceId) ?? null
  const candidate = evidence?.meta?.candidate
  const branch = typeof room.branch === 'string' && room.branch !== '' ? room.branch : room.primaryBranch
  const ref = typeof candidate === 'string' && candidate !== '' ? candidate : branch
  ensureCopyAt({ workspace: workspace ?? workspaceOf(room), room, path, ref })
  return true
}

export { proofRejectionOf } from './review/verdict.js'
export { resumePausedForReviewPass } from './review/settle.js'

// 复核的对外入口：房间只看见 request / consume / fail / isBusy。
// 一轮复核的状态在 review/session.js，发起在 request.js，一票算不算数在 verdict.js，收口后去哪在 settle.js。
export const createReviewCoordinator = ({
  store,
  roomId,
  sendToMember,
  handoff = null,
  previews = null,
  attachments = null,
  memberEnv = null,
  refreshCapabilities = null,
  advanceStage = null,
  runCommand = runCheck,
  emit = null,
  queueWork = null,
}) => {
  const handoffTrigger = handoff?.trigger ?? (async ({ to, prompt, privateRoom }) => sendToMember(
    to,
    prompt,
    privateRoom === true ? { privateRoom: true } : {},
  ))
  // 盲评不能只写在提示词里：群聊里有执行官的过程话，复核信和催问都只进验收员自己的线程。
  const session = createReviewSession({
    store,
    roomId,
    // 重启后从轮次的检查点恢复复核；没有检查点就是全新的一拍。
    initial: store.readRoom?.(roomId)?.workRound?.review ?? null,
    // 复核催问必须送到：成员忙就排队，不再“送不到就把复核作废”；
    // 非 busy 的错误仍交给 session 收口，房间至少能看到“再叫一次复核”的卡。
    deliver: async (request, text) => {
      // 催问会叫起验收员的下一回合：先把副本重置到候选提交，别让它判自己上一回合留下的改动。
      // 重置失败不拦这一拍：复核发起时已经验过副本能用；这里失败多半是测试/普通目录，
      // 保留旧行为，把失败记成事实，不把一整轮复核因此作废。
      try {
        refreshVerifierCopy({ store, roomId, verifier: request.verifier, evidenceId: request.evidenceId })
      } catch (error) {
        store.appendEvent?.(roomId, 'review.copy_refresh_failed', {
          stage: request.stage,
          verifier: request.verifier,
          evidenceId: request.evidenceId,
          reason: String(error?.message ?? error).slice(0, 300),
        })
        systemNotice({ store, roomId, text: '复核副本没能重置到这一版；这次照常叫验收员。', error, show: false })
      }
      return deliverSystem({
        store,
        roomId,
        memberId: request.verifier,
        text,
        options: {
          intent: 'review',
          ...(request.privateRoom === true ? { privateRoom: true } : {}),
        },
        label: '复核催问',
        send: (memberId, text, options) => sendToMember(memberId, text, options),
      })
    },
  })

  return {
    request: (stageIndex, options = {}) => startReview({
      ...options,
      store, roomId, session, stageIndex, handoffTrigger, previews, attachments, memberEnv, refreshCapabilities, advanceStage, sendToMember, runCommand, emit,
    }),
    consume: params => consumeVerdict({
      store, roomId, session, runCommand, advanceStage, handoffTrigger, memberEnv, emit, queueWork, ...params,
    }),
    // 验收员这一回合没跑完（被停下、失败）：复核不能就这么挂着等人等到超时。
    // 一次抖动不等于一次停摆：平台先把这一拍重发一次（同一位验收员、同一份证据），
    // 连续失败才如实收口交给人。用户不该为一次网络抖动点“再叫一次复核”。
    fail: ({ memberId, reason = '' }) => {
      const pending = session.requestOf(memberId)
      if (pending === undefined || pending.expired === true) return false
      const round = session.current()
      if (round?.retried !== true) {
        if (pending.assignment?.id !== undefined && pending.assignment?.id !== null &&
          isOpenAssignment(pending.assignment) && pending.assignment.sentAt != null) {
          closeAssignment(store, pending.assignment.id, 'failed')
        }
        store.appendEvent(roomId, 'review.retried', { stage: pending.stage, verifier: memberId })
        store.appendMessage(roomId, { kind: 'system', text: '验收员这一回合没有跑完；平台再叫一次。' })
        session.dropRound()
        void startReview({
          store,
          roomId,
          session,
          stageIndex: pending.stage,
          handoffTrigger,
          previews,
          attachments,
          memberEnv,
          refreshCapabilities,
          retried: true,
          // 第一拍的停止带进新一拍：最后那张收据要能说清“谁、试过什么”。
          attempts: [{ verifier: memberId, text: reason, reason: 'stopped', at: Date.now() }],
          sendToMember,
          emit,
        }).catch(() => {
          systemNotice({ store, roomId, text: '平台重发复核也没成功；这一步等你处理。', show: true })
        })
        return true
      }
      session.expire(pending, reason === '' ? '复核回合没有跑完；这一轮仍未通过。' : reason, 'stopped')
      return true
    },
    isBusy: () => session.isBusy(),
  }
}
