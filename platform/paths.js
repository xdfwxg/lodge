// 产品的两个工作根：成员的副本放哪、房间的工作副本放哪。
// 桌面壳、基座启动器和业务都要在同一件事上写到同一条路径，所以这份事实放在这里
// （shared 是纯契约层，不碰 node 内置模块；这里明确只给宿主侧用）。
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export const workspaceRoot = () => (
  process.env.CREW_WORKSPACE_ROOT === undefined
    ? join(homedir(), 'CrewWorkspaces')
    : resolve(process.env.CREW_WORKSPACE_ROOT)
)

// 成员的工作副本根：和 workspace 根一样，属于产品的路径事实，只有一个来源。
export const worktreeRoot = () => (
  process.env.CREW_WORKTREE_ROOT === undefined
    ? join(homedir(), 'CrewWorktrees')
    : resolve(process.env.CREW_WORKTREE_ROOT)
)
