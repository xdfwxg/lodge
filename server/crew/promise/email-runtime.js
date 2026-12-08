import { emailReady, sendEmail } from '../delivery/email.js'
import { promiseOf } from './contract.js'

const notice = (store, roomId, text) => store.appendMessage?.(roomId, {
  kind: 'system',
  text,
  meta: { kind: 'notice', show: true },
})

// 投递是平台动作：同一轮只排一次，成功或最终失败都记在承诺上。
export const createEmailRunner = ({
  store,
  emit,
  send = sendEmail,
  ready = emailReady,
}) => async event => {
  const room = store.readRoom(event.roomId)
  if (room === null) return true
  const promise = promiseOf(room)
  if (promise === null || promise.delivery?.channel !== 'email') return true
  if (promise.status !== 'active') return true
  if (ready() !== true) {
    notice(store, room.id, '邮箱还没接上；这一期没有发出去。')
    return true
  }
  const payload = event.payload ?? {}
  const to = String(payload.to || promise.delivery.to || '').trim()
  if (to === '' || String(payload.text ?? '').trim() === '') {
    notice(store, room.id, '这一期没有可发的正文；邮件没有发出去。')
    return true
  }
  try {
    const sent = await send({ to, subject: payload.subject, text: payload.text })
    const updated = store.updateRoom(room.id, current => {
      if (current.promise?.version !== promise.version) return null
      current.promise = {
        ...current.promise,
        lastEmailAt: Date.now(),
        lastEmailStatus: 'sent',
        lastEmailTo: to,
        lastEmailId: sent?.id ?? '',
        version: promise.version + 1,
      }
      return { events: [{ type: 'promise.emailed', payload: { roundId: payload.roundId ?? null, to } }] }
    })
    if (updated !== null) {
      notice(store, room.id, `已发到 ${to}`)
      emit('room', updated)
    } else {
      // 邮件已经发出去了，这个事实不能因为承诺同时被改过就丢掉。
      store.appendEvent?.(room.id, 'promise.emailed', {
        roundId: payload.roundId ?? null,
        to,
        versionChanged: true,
      })
      notice(store, room.id, `已发到 ${to}；承诺同时被改过，这次投递没有写回旧设置。`)
    }
    return true
  } catch (error) {
    // 邮件是外部写操作：抛错可能是发之前失败，也可能是已经发出去但回执丢了。
    // 不自动重试；记成“不确定”，让人先核对，需要时从死信里显式再发一次。
    const reason = String(error?.message ?? error).slice(0, 300)
    try {
      const updated = store.updateRoom(room.id, current => {
        if (current.promise?.version !== promise.version) return null
        current.promise = {
          ...current.promise,
          lastEmailAt: Date.now(),
          lastEmailStatus: 'unknown',
          lastEmailTo: to,
          lastEmailError: reason,
          version: promise.version + 1,
        }
        return { events: [{ type: 'promise.email_unknown', payload: { roundId: payload.roundId ?? null, to } }] }
      })
      if (updated !== null) {
        notice(store, room.id, '邮件可能已经发出，先核对；要再发一次，从待处理里点“再发一次”。')
        emit('room', updated)
      } else {
        store.appendEvent?.(room.id, 'promise.email_unknown', {
          roundId: payload.roundId ?? null,
          to,
          versionChanged: true,
        })
        notice(store, room.id, '邮件可能已经发出，先核对；承诺同时被改过，这次结果没有写回旧设置。')
      }
    } catch {}
    // 交给队列进死信；maxAttempts 是 1，不会自动重发。
    throw error
  }
}
