import { runCheck } from '../checks/runner.js'
import { isOpenAssignment, transitionAssignment } from '../../../assignments.js'
import { createReviewSession } from './review/session.js'
import { startReview } from './review/request.js'
import { consumeVerdict } from './review/verdict.js'

export { visualMatchesAudit, proofRejectionOf } from './review/verdict.js'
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
  advanceStage = null,
  runCommand = runCheck,
  emit = null,
  interrupt = null,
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
    deliver: (request, text) => sendToMember(request.verifier, text, {
      intent: 'review',
      ...(request.privateRoom === true ? { privateRoom: true } : {}),
    }),
  })

  return {
    request: (stageIndex, options = {}) => startReview({
      interrupt,
      ...options,
      store, roomId, session, stageIndex, handoffTrigger, previews, attachments, advanceStage, sendToMember, runCommand, emit,
    }),
    consume: params => consumeVerdict({
      store, roomId, session, runCommand, advanceStage, handoffTrigger, emit, ...params,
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
          transitionAssignment(store, pending.assignment.id, 'failed', { resultText: '复核回合没有跑完，平台重发一次' })
        }
        store.appendEvent(roomId, 'review.retried', { stage: pending.stage, verifier: memberId })
        store.appendMessage(roomId, { kind: 'system', text: '验收员这一回合没有跑完；平台再叫一次。' })
        session.dropRound()
        void startReview({
          store,
          roomId,
          session,
          interrupt,
          stageIndex: pending.stage,
          handoffTrigger,
          previews,
          attachments,
          retried: true,
          // 第一拍的停止带进新一拍：最后那张收据要能说清“谁、试过什么”。
          attempts: [{ verifier: memberId, text: reason, reason: 'stopped', at: Date.now() }],
          sendToMember,
          emit,
        }).catch(() => {
          store.appendMessage(roomId, { kind: 'system', text: '平台重发复核也没成功；这一步等你处理。' })
        })
        return true
      }
      session.expire(pending, reason === '' ? '复核回合没有跑完；这一轮仍未通过。' : reason, 'stopped')
      return true
    },
    isBusy: () => session.isBusy(),
  }
}
