import { closeAssignment, isOpenAssignment } from '../../../../assignments.js'
import { WAIT_KIND, closeWait } from '../../../../waits.js'
import { applyRoundEvents } from '../../../../rounds/command.js'

// 一轮复核的生命周期：谁在看、什么时候算停、超时怎么收尾。
// 发起（request.js）、一票算不算数（verdict.js）、一轮结束后去哪（settle.js）都只通过这一份状态说话；
// 房间的复核状态只有这里可写，别处只读。
export const createReviewSession = ({ store, roomId, deliver, initial = null }) => {
  // 重启后内存里什么都没有：复核的检查点在 workRound.review，从这里把谁在看、哪份证据恢复回来。
  let round = initial?.active === true && initial.round !== null && initial.round !== undefined
    ? { ...initial.round, requests: new Map(Object.entries(initial.round.requests ?? {})) }
    : null
  const stale = new Set(Array.isArray(initial?.stale) ? initial.stale : [])

  // 复核状态只活在这里，所以每次变化都写一份检查点事实；重启后由 reducer 投影回来。
  const snapshot = () => ({
    active: round !== null,
    round: round === null ? null : { ...round, requests: Object.fromEntries(round.requests ?? []) },
    stale: [...stale],
  })
  const sync = () => {
    applyRoundEvents({ store, roomId, events: [{ type: 'review.synced', payload: { review: snapshot() } }] })
  }

  const waiting = () => [...(round?.requests.values() ?? [])].filter(request => request.expired !== true)
  const isCurrent = target => round !== null && round === target
  const requestOf = memberId => round?.requests.get(memberId)

  // 一拍复核的终态：到时间，或者验收员交了无效判定。
  // 每位验收员各自收尾；最后一位收尾时把整轮为什么结束说清楚。
  const expire = (request, text, reason = 'timeout') => {
    if (request === undefined || request === null || request.expired === true) return false
    if (requestOf(request.verifier) !== request) return false
    request.expired = true
    // 收口也是这一拍复核的终态；否则它会一直挂在 sent，最后挡住交付。
    if (request.assignment !== null && request.assignment !== undefined &&
      isOpenAssignment(request.assignment) && request.assignment.sentAt != null) {
      closeAssignment(store, request.assignment.id, 'failed')
    }
    store.appendEvent(roomId, 'review.timeout', { stage: request.stage, verifier: request.verifier })
    // 这一拍复核收口了：等待事实跟着清掉，别让房间继续“等一个不会来的判定”。
    closeWait({ store, roomId, kind: WAIT_KIND.review, stage: request.stage, owner: request.verifier, reason })
    // 一次停下只留一张收据：每位验收员的经过先记在轮次里，等整轮收口时随收据一起交；
    // 不再一人一条系统消息。
    round.attempts = [...(round.attempts ?? []), { verifier: request.verifier, text, reason, at: Date.now() }]
    // 同一位验收员只记一次：重开复核再超时，不能在状态里写两遍名字。
    round.timedOut = (round.timedOut ?? []).includes(request.verifier)
      ? round.timedOut
      : [...(round.timedOut ?? []), request.verifier]
    // 不是每次结束都因为“到时间”：验收员交了无效判定也算一次结束，说清是哪种。
    round.finishReason = round.finishReason ?? reason
    if (waiting().length === 0) {
      round.finished = true
      const invalid = round.finishReason === 'invalid'
      const platform = round.finishReason === 'platform'
      const stopped = round.finishReason === 'stopped'
      store.appendMessage(roomId, {
        kind: 'system',
        text: platform
          ? `这次复核没能完成：平台自己没跑成检查。${round.passed}/${round.total} 位验收员通过。执行端口恢复后再叫一次复核。`
          : invalid
            ? `这次复核没有拿到有效结论：${round.passed}/${round.total} 位验收员通过。可以再叫一次复核，或退回重做。`
            : stopped
              ? `这次复核没有跑完：${round.passed}/${round.total} 位验收员通过；其余未回报，不能确认。可以重新发起复核。`
              : `这次复核到时间了：${round.passed}/${round.total} 位验收员通过；其余未回报，不能确认。可以重新发起复核。`,
        meta: {
          kind: 'review_timeout',
          stage: round.stage,
          verifiers: round.timedOut,
          reason: round.finishReason,
          attempts: round.attempts ?? [],
        },
      })
    }
    sync()
    return true
  }

  return {
    current: () => round,
    // 检查点：session 自己的变化会自动写；外部直接改了 pending（催问计数、判定计数）后要显式调一次。
    sync,
    isCurrent,
    requestOf,
    waiting,
    isBusy: () => waiting().length > 0,
    // 新一拍复核里被重新请求的验收员不再算“旧回合的迟到者”：
    // 上一拍没跑完时 dropRound 记了 stale，不在这里清掉会把新回合的判定一起吞掉（真房：验收员交了判定但房间一直等）。
    begin: next => {
      round = next
      for (const memberId of round.requests.keys()) stale.delete(memberId)
      sync()
    },
    // 新一拍的请求是在 begin 之后逐人准备好的：先放进这一拍，等真正开始的新回合判定到达时，
    // 由 takeStale 按回合开始时间判断它是不是旧拍的迟到者。
    attach: (memberId, request) => {
      if (round === null) return
      round.requests.set(memberId, request)
    },
    end: () => {
      round = null
      sync()
    },
    expire,
    // 催问送不到（基座忙、连接断）不能悄悄吞掉：复核会挂在那里没人知道。
    // 送不到就按平台原因收口，房间至少能看到“再叫一次复核”的卡。
    deliver: (request, text) => Promise.resolve(deliver(request, text)).catch(() =>
      expire(request, '复核没能继续：消息没有送到验收员；可以再叫一次复核。', 'platform')),
    // 证据换了、或房间重新发起：旧回合的结论不再算数，连交接一起放下。
    dropRound: () => {
      if (round === null) return
      for (const [memberId, request] of round.requests) {
        stale.add(memberId)
        // 这一拍复核被放下了：等待事实也要跟着收，别让房间继续等一个已经作废的判定。
        closeWait({ store, roomId, kind: WAIT_KIND.review, stage: request.stage, owner: request.verifier ?? memberId, reason: 'dropped' })
      }
      round = null
      sync()
    },
    takeStale: (memberId, { startedAt = null } = {}) => {
      if (!stale.has(memberId)) return false
      const request = round?.requests.get(memberId)
      const requestedAt = Number(request?.requestedAt)
      // 新一拍的回合在新请求之后开始，就不是旧拍的迟到者：判定照常算数。
      // 旧回合即使在新请求发出后才回来，开始时间也早于请求时刻，仍然被忽略。
      const fresh = Number.isFinite(startedAt) && Number.isFinite(requestedAt) && startedAt >= requestedAt
      stale.delete(memberId)
      sync()
      return !fresh
    },
  }
}
