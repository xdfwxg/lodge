// 回合进行中的写边界：包外的已跟踪文件一被改、被删，就停在这一秒，不等交回。
// 交回时的边界（runtime/result.js）仍然保留，作为最后一道：两者用同一个判定（filesOutsidePackage）。
import { addedFilesOf, filesOutsidePackage } from '../delivery/write-boundary.js'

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

// 不轮询：每条工具活动触发一次检查。发现越界先让一拍，再确认一次——
// 扩包放行可能比这次改动晚到一条消息；两次都越界才停人。
export const createBoundaryWatch = ({
  scopeOf,
  changesOf,
  onViolation,
}) => {
  const checks = new Map()
  const suspects = new Set()
  let disposed = false

  const check = async memberId => {
    let scope = null
    try { scope = await scopeOf(memberId) } catch { scope = null }
    if (scope === null || scope === undefined) {
      suspects.delete(memberId)
      return
    }
    let dirty = null
    try { dirty = await changesOf(memberId) } catch { dirty = null }
    if (dirty === null || dirty === undefined || dirty.unread === true) return
    const outside = outsideOf({ dirty, scope })
    if (outside.length === 0) {
      suspects.delete(memberId)
      return
    }
    // 放行可能比这次改动晚到一条活动：第一次只记怀疑，下一条活动再看，
    // 两次都越界才停人。不用墙上时钟，也不会因为放行晚到而误停。
    if (!suspects.has(memberId)) {
      suspects.add(memberId)
      return
    }
    suspects.delete(memberId)
    if (disposed) return
    await onViolation({ memberId, stageIndex: scope.stageIndex, files: outside, root: scope.root })
  }

  const watch = memberId => {
    if (typeof memberId !== 'string' || memberId === '') return Promise.resolve()
    const running = checks.get(memberId)
    // 上一拍还没跑完（git 卡住）就不叠加：宁可少看一眼，也不让检查排队。
    if (running !== undefined) return running
    const task = check(memberId).catch(() => {}).finally(() => checks.delete(memberId))
    checks.set(memberId, task)
    return task
  }

  const stop = memberId => {
    checks.delete(memberId)
    suspects.delete(memberId)
  }
  const dispose = () => {
    disposed = true
    checks.clear()
    suspects.clear()
  }

  return { watch, stop, dispose, watching: () => new Set(checks.keys()) }
}
