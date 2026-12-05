// 平台 → 成员的系统消息投递：忙不是失败，排队等；超过期限才写一条可见的“没送到”。
// 人的消息按 from === 'you' 走同一条队列（live.js 的 member.resend）；这里给系统消息补上同一种语义。
import { randomUUID } from 'node:crypto'
import { busyBaseDeferral, isBaseBusy } from './base-busy.js'
import { systemNotice } from './notices.js'

export const DURABLE = 'durable'
export const BEST_EFFORT = 'best-effort'

// 尝试一次；忙就按策略排队或丢弃。非 busy 的错误照常抛给调用方，
// 由调用方决定是提示、收口还是重试——投递层不替业务吞异常。
export const deliverSystem = async ({
  store,
  roomId,
  roundId = null,
  memberId,
  text,
  options = {},
  label = '',
  policy = DURABLE,
  expiresAt = null,
  send,
  now = Date.now(),
} = {}) => {
  if (typeof memberId !== 'string' || memberId === '' || typeof text !== 'string' || text === '') {
    return { delivered: false, reason: 'invalid' }
  }
  // 同一条系统消息的每次尝试共用一个 sendId：基座靠它识别“这条已经受理过”，
  // 响应丢了重投也不会起第二个回合。调用方显式给的 id 优先。
  const outbound = {
    ...options,
    sendId: typeof options.sendId === 'string' && options.sendId !== '' ? options.sendId : randomUUID(),
  }
  try {
    await send(memberId, text, outbound)
    return { delivered: true }
  } catch (error) {
    if (!isBaseBusy(error)) throw error
    if (policy !== DURABLE) {
      store.appendEvent?.(roomId, 'delivery.dropped', {
        memberId,
        intent: typeof options.intent === 'string' ? options.intent : '',
        reason: 'busy',
      })
      return { delivered: false, dropped: true }
    }
    if (Number.isFinite(expiresAt) && now >= expiresAt) {
      store.appendEvent?.(roomId, 'delivery.expired', { memberId, label })
      return { delivered: false, expired: true }
    }
    const queued = store.enqueueWork?.({
      roomId,
      roundId,
      kind: 'member.deliver',
      payload: { memberId, text, options: outbound, label, policy, expiresAt },
      availableAt: now + 5_000,
      maxAttempts: 60,
    })
    store.appendEvent?.(roomId, 'delivery.queued', { memberId, label })
    return { delivered: false, queued: queued !== null && queued !== undefined }
  }
}

// 队列到期后的重投：忙就推迟（不消耗尝试），过期或彻底失败都落一条可见事实。
export const handleMemberDelivery = async ({ store, event, send, now = Date.now() } = {}) => {
  const data = event?.payload ?? {}
  const memberId = typeof data.memberId === 'string' ? data.memberId : ''
  if (memberId === '' || typeof data.text !== 'string' || data.text === '') return true
  if (Number.isFinite(data.expiresAt) && now >= data.expiresAt) {
    store.appendEvent?.(event.roomId, 'delivery.expired', { memberId, label: data.label ?? '' })
    return true
  }
  try {
    await send(memberId, data.text, data.options ?? {})
    store.appendEvent?.(event.roomId, 'delivery.delivered', { memberId, label: data.label ?? '' })
    return true
  } catch (error) {
    const availableAt = busyBaseDeferral({ error, createdAt: event.createdAt, now })
    if (availableAt !== null) {
      store.deferWork?.(event.id, { availableAt, leaseToken: event.leaseToken })
      throw Object.assign(new Error('成员还在忙；等它空出来再送'), { deferred: true })
    }
    const what = typeof data.label === 'string' && data.label !== '' ? data.label : '一条消息'
    // 没送到是等人处理的事：进主时间线，不能只留一条账本。
    systemNotice({
      store,
      roomId: event.roomId,
      text: `${what}没有送到；这一步先停在这里，待处理。`,
      show: true,
      meta: { deliveryFailed: true, memberId },
    })
    store.appendEvent?.(event.roomId, 'delivery.failed', {
      memberId,
      label: data.label ?? '',
      reason: String(error?.message ?? error),
    })
    return true
  }
}
