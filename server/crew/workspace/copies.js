// 成员副本的生命周期只有一个拥有者：探活 → 刷新到这一拍 → 坏了就地重建。
// provider 只提供机制（git 怎么 checkout、普通目录怎么拷），这里只决定“该做哪一步、
// 做完之后世界上是什么状态”。之前这段判断分散在复核发起、对账器和三个 provider 的补丁里，
// 于是同一件事（副本坏了）有三次不同的处理，谁都没说清“现在这份副本算什么”。
//
// 创建和销毁不在这里：开成员只在 `members/add.js` 一条路，撤成员只在 `members/remove.js` 一条路，
// 两者都直接走 provider；这条线只管**已经存在的副本**还能不能用。
import { existsSync } from 'node:fs'

// 和 provider 的 probeWorktree 同一套词，不另造一套状态名。
// ok 能用；missing 没有这份副本；broken 在但打不开（git 台账丢了、目录被删了一半）；
// skip 没有可问的路径。
export const COPY_STATE = Object.freeze({
  ok: 'ok',
  missing: 'missing',
  broken: 'broken',
  skip: 'skip',
})

// provider 知道怎么判自己的副本；不提供探针的实现退到“目录在不在”这一条世界事实。
export const copyHealth = ({ workspace, path }) => {
  if (typeof path !== 'string' || path === '') return COPY_STATE.skip
  if (typeof workspace?.probeWorktree === 'function') {
    const state = workspace.probeWorktree({ path })
    if (state === COPY_STATE.ok || state === COPY_STATE.missing || state === COPY_STATE.broken) return state
  }
  return existsSync(path) ? COPY_STATE.ok : COPY_STATE.missing
}

// 尽力把一份坏了的副本按源仓库重建；provider 不会修就如实说不会。
const repair = ({ workspace, room, path, ref = '' }) => {
  if (typeof workspace?.repairReviewCopy !== 'function') return false
  const source = typeof room?.sourceRepo === 'string' ? room.sourceRepo : ''
  // 重建也要回到这一拍复核的候选提交：按源仓库 HEAD 重建会让验收员看错一份树。
  return workspace.repairReviewCopy({ path, source, from: room?.repoPath, branch: ref }) === true
}

// 复核前把副本刷到这一拍：先刷新（provider 自己会顺手修坏掉的 git 台账），
// 刷新失败或刷新完仍然不可用，再按源仓库重建一次；两次都不行就把错误交给调用方。
// 返回的是**刷新之后世界上的样子**，不是“这次调用声称做了什么”——
// provider 在路径越界时会静默不动，只有回来再问一次才不会被它骗过去。
export const ensureCopyAt = ({ workspace, room, path, ref = '' }) => {
  if (typeof path !== 'string' || path === '') throw new Error('没有复核副本路径')
  const before = copyHealth({ workspace, path })
  if (typeof workspace?.refreshReviewCopy !== 'function') {
    // provider 没有“刷到某一拍”这件事（也不该有）：能用就接着用，不能用就如实说。
    if (before !== COPY_STATE.ok) throw new Error(`复核副本不可用（${before}）`)
    return { state: COPY_STATE.ok, repaired: false, recreated: false }
  }
  const source = typeof room?.sourceRepo === 'string' ? room.sourceRepo : ''
  try {
    workspace.refreshReviewCopy({ path, branch: ref, source, from: room?.repoPath })
  } catch (error) {
    if (!repair({ workspace, room, path, ref })) throw error
  }
  const after = copyHealth({ workspace, path })
  if (after === COPY_STATE.ok) {
    return {
      state: COPY_STATE.ok,
      // 只有“本来是坏的、现在能用了”才算修过；第一次建出来是重建，不是修复。
      repaired: before === COPY_STATE.broken,
      recreated: before === COPY_STATE.missing,
    }
  }
  if (repair({ workspace, room, path, ref }) && copyHealth({ workspace, path }) === COPY_STATE.ok) {
    return {
      state: COPY_STATE.ok,
      repaired: before === COPY_STATE.broken,
      recreated: before === COPY_STATE.missing,
    }
  }
  throw new Error(`复核副本不可用（${after}）`)
}

// 对账用：只看、只修，不换这一拍。执行官的工作副本里可能还有没交回的活，
// 坏了只报给人，绝不由平台删掉重建——那会连同没交回的工作一起抹掉。
export const restoreCopy = ({ workspace, room, path }) => {
  const state = copyHealth({ workspace, path })
  if (state === COPY_STATE.ok || state === COPY_STATE.skip) return state
  return repair({ workspace, room, path }) && copyHealth({ workspace, path }) === COPY_STATE.ok
    ? COPY_STATE.ok
    : state
}
