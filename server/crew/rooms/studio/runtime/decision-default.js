import { DECISION_STATUS, answerDecision } from '../../../../../shared/decision.js'
import { INTERNAL_PROMPT_MARKER } from '../../../internal-prompts.js'
import { applyRoundEvents } from '../../../rounds/command.js'
import { leadMemberOf } from '../../../room-members.js'

// 可逆的决策卡到期没人回：按推荐项继续，并把选择送回规划师。
// 只做这一件事。卡能不能事后改由规划师开卡时写明；不可逆的卡永远不自动选。
export const applyDecisionDefault = async ({
  store,
  roomId,
  room = null,
  sendToMember = null,
  emit = null,
  now = Date.now(),
} = {}) => {
  const current = room ?? store.readRoom?.(roomId) ?? null
  if (current === null) return false
  const pending = current.pendingDecision
  if (pending?.status !== DECISION_STATUS.open) return false
  if (pending.reversible !== true) return false
  if (!Number.isFinite(pending.defaultAt) || now < pending.defaultAt) return false
  const result = answerDecision(pending, 'default', now)
  if (result.error !== undefined) return false
  const answered = result.decision
  const updated = applyRoundEvents({
    store,
    roomId,
    events: [{
      type: 'decision.defaulted',
      payload: {
        id: answered.id,
        optionId: answered.answer?.optionId ?? null,
        status: answered.status,
        decision: answered,
        at: now,
      },
    }],
  })
  if (updated === null) return false
  const chosen = answered.options?.find(option => option.id === answered.answer?.optionId)
  const title = chosen?.title ?? answered.answer?.optionId ?? ''
  store.appendMessage?.(roomId, {
    kind: 'system',
    text: `等了一会儿没有回复，先按推荐项继续：${title}。想换方向直接说。`,
    meta: { kind: 'decision_default', decisionId: answered.id, optionId: answered.answer?.optionId ?? null },
  })
  const lead = leadMemberOf(current)?.id ?? null
  if (lead !== null && typeof sendToMember === 'function') {
    const waited = Math.max(1, Math.round((now - (pending.askedAt ?? now)) / 60_000))
    const prompt = [
      `你之前开的决策卡「${pending.question}」等了 ${waited} 分钟没人回，平台按推荐项继续：${title}。`,
      `会发生：${chosen?.effect ?? answered.answer?.effect ?? ''}`,
      '用户之后仍可以改方向；按这个方向继续，不要重复问同一个问题，也不要把选项再列一遍。',
      INTERNAL_PROMPT_MARKER,
    ].join('\n')
    try {
      await sendToMember(roomId, lead, prompt, { intent: 'decision', from: 'system' })
    } catch {}
  }
  emit?.('room', store.readRoom?.(roomId) ?? updated)
  return true
}
