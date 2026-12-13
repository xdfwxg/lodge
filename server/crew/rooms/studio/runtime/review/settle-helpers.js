import { createHash } from 'node:crypto'
import { leavePause } from '../../../../pause.js'
import { systemNotice } from '../../../../notices.js'
import { refreshMemberCopyAt } from '../member-copy.js'
import { workspaceOf } from '../workspace.js'
import { CHECK_RED } from '../../acceptance/proofs.js'
import { verificationObligationsOf } from '../../acceptance/verification-obligations.js'
import { ROOM_STATE } from '../../../../../../shared/states.js'

// 复核收口用的共享写入和纯判断。分路执行器只依赖这里的一份，不各写一份。

// 同一份检查、同样的输出再次跑红，说明再退一次也不会变：这一步该交给人。
// 只认平台亲手跑出来的红（平台拒收），验收员的判定不参与这条。
export const checkFingerprintOf = acceptance => {
  const red = (Array.isArray(acceptance) ? acceptance : []).filter(CHECK_RED)
  if (red.length === 0) return ''
  const digest = text => createHash('sha256').update(String(text ?? '').slice(-200)).digest('hex').slice(0, 12)
  const parts = red
    .map(item => `${item.command ?? ''}|${item.exit ?? ''}|${digest(item.output)}`)
    .sort()
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16)
}

// 返工只带还开着的要求：机器收据红了/没绑住、语义判定不过，都是执行官要修的那几条。
// 老房没有契约、推不出条款时返回空数组，返工仍按整步走。
export const reworkClauseIdsOf = ({ store, roomId, room, stageIndex }) => {
  try {
    const events = typeof store.readEvents === 'function' ? store.readEvents(roomId, 5000) : []
    const messages = store.readMessages(roomId) ?? []
    const { obligations } = verificationObligationsOf({ room, messages, events })
    return [...new Set((Array.isArray(obligations) ? obligations : [])
      .filter(item => (
        item.stage === stageIndex &&
        item.clauseId !== null &&
        // 判过没过的条款要修；机器要求没验过（缺检查/没绑住）也要修。
        // 归规划师的（判不了、契约缺口）不进执行官返工包——那不是交付的问题。
        ((item.state === 'rejected' && item.route === 'executor') ||
          (item.verification === 'machine' && item.state === 'open'))
      ))
      .map(item => item.clauseId))]
  } catch {
    return []
  }
}

// 让规划师的决定和受审交付看同一份产物：它的副本先对齐到这一拍候选。
// 对齐失败不拦决定：交接里已经有 diff / 证据，规划师按这些判断；失败留一条可查的事实。
export const refreshDecisionCopy = ({ store, roomId, room, stageIndex, memberId, evidenceId }) => {
  if (typeof memberId !== 'string' || memberId === '' ||
    typeof evidenceId !== 'string' || evidenceId === '') return
  try {
    const current = store.readRoom(roomId) ?? room
    const refreshed = refreshMemberCopyAt({
      store,
      roomId,
      memberId,
      evidenceId,
      workspace: workspaceOf(current),
    })
    store.appendEvent?.(roomId, refreshed ? 'decision.copy_refreshed' : 'decision.copy_unavailable', {
      stage: stageIndex,
      memberId,
      evidenceId,
    })
  } catch (error) {
    store.appendEvent?.(roomId, 'decision.copy_refresh_failed', {
      stage: stageIndex,
      memberId,
      evidenceId,
      reason: String(error?.message ?? error).slice(0, 300),
    })
    systemNotice({ store, roomId, text: '决定用的副本没能对齐这次交付；规划师按交接里的说明判断。', error, show: false })
  }
}

// 规划师已经就同一版测试改动往前走了一版契约：这次不再拦。
// 指纹不同（执行官又改了一版测试）就必须重新确认，不能一次放行整步。
export const standardEditAccepted = ({ events = [], stage, fingerprint, contractRevision = 0 }) => {
  const last = [...(Array.isArray(events) ? events : [])]
    .reverse()
    .find(event => event?.type === 'review.standard_edit_routed' && (event?.payload?.stage ?? 0) === stage)
  if (last === undefined || fingerprint === '') return false
  if (last.payload?.fingerprint !== fingerprint) return false
  return Number(contractRevision) > Number(last.payload?.contractRevision ?? 0)
}

// 复核通过就是进展：暂停中的房间先恢复，否则系统收口会被“房间已暂停”挡住，
// 一条已经通过的判定就永远落不了地。
export const resumePausedForReviewPass = (store, roomId) => {
  const room = store.readRoom(roomId)
  if (room?.state !== ROOM_STATE.paused) return false
  const updated = store.updateRoom(roomId, current => {
    if (current.state !== ROOM_STATE.paused) return null
    leavePause(current)
    return { events: [{ type: 'room.resumed', payload: { reason: 'review-passed' } }] }
  })
  return updated !== null
}
