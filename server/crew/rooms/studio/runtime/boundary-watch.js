// 回合进行中的写边界：包外的已跟踪文件一被改、被删，就停在这一秒，不等交回。
// 交回时的边界（runtime/result.js）仍然保留，作为最后一道：两者用同一个判定（filesOutsidePackage）。
import { addedFilesOf, filesOutsidePackage } from '../delivery/write-boundary.js'

export const BOUNDARY_WATCH_INTERVAL = 2000
// 停下之前再看一眼：申请扩包的放行消息可能比这次改动晚到一个心跳。
export const BOUNDARY_SETTLE_MS = 1000

// 回合中间只判“已跟踪文件被改、被删”。新加的文件先不判：证明还没写，
// 证明点名的辅助脚本要到交回时才认得出来——在回合中判它，会把合法的辅助脚本当成越界。
export const watchedChangesOf = dirty => {
  const added = new Set(addedFilesOf(dirty?.status))
  return (Array.isArray(dirty?.files) ? dirty.files : []).filter(file => !added.has(file))
}

const outsideOf = ({ dirty, scope }) => filesOutsidePackage({
  files: watchedChangesOf(dirty),
  allowed: scope.allowed,
  added: [],
  reserved: scope.reserved,
})

export const createBoundaryWatch = ({
  scopeOf,
  changesOf,
  onViolation,
  intervalMs = BOUNDARY_WATCH_INTERVAL,
  settleMs = BOUNDARY_SETTLE_MS,
  setTimer = setInterval,
  clearTimer = clearInterval,
}) => {
  const watching = new Map()
  const stop = memberId => {
    const timer = watching.get(memberId)
    if (timer === undefined) return
    clearTimer(timer)
    watching.delete(memberId)
  }
  const tick = async memberId => {
    let scope = null
    try { scope = await scopeOf(memberId) } catch { scope = null }
    // 不在做活（没有指派、没有包）：停表。交回后再派活会重新开始。
    if (scope === null || scope === undefined) { stop(memberId); return }
    let dirty = null
    try { dirty = await changesOf(memberId) } catch { dirty = null }
    if (dirty === null || dirty === undefined || dirty.unread === true) return
    let outside = outsideOf({ dirty, scope })
    if (outside.length === 0) return
    // 放行可能刚落地：等一拍再判一次，只有两次都越界才停。
    if (settleMs > 0) {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, settleMs)
        timer.unref?.()
      })
      try { scope = await scopeOf(memberId) } catch { scope = null }
      if (scope === null || scope === undefined) { stop(memberId); return }
      try { dirty = await changesOf(memberId) } catch { dirty = null }
      if (dirty === null || dirty === undefined || dirty.unread === true) return
      outside = outsideOf({ dirty, scope })
      if (outside.length === 0) return
    }
    stop(memberId)
    await onViolation({ memberId, stageIndex: scope.stageIndex, files: outside, root: scope.root })
  }
  const watch = memberId => {
    if (typeof memberId !== 'string' || memberId === '') return
    if (watching.has(memberId)) return
    let busy = false
    const timer = setTimer(() => {
      // 上一拍还没跑完（git 卡住）就不叠加：宁可少看一眼，也不让检查排队。
      if (busy) return
      busy = true
      return tick(memberId).catch(() => {}).finally(() => { busy = false })
    }, intervalMs)
    timer?.unref?.()
    watching.set(memberId, timer)
  }
  const dispose = () => {
    for (const memberId of [...watching.keys()]) stop(memberId)
  }
  return { watch, stop, dispose, watching: () => new Set(watching.keys()) }
}
