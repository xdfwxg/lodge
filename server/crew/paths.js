import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { workspaceRoot, worktreeRoot } from '../../platform/paths.js'

// 两个工作根的事实放在 shared：桌面壳和基座启动器也要读同一份。
export { workspaceRoot, worktreeRoot }

const gitToplevel = () => {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

// CREW_REPO 是手动房间的默认仓库；实时房间用自己的 repoPath。
const projectRoot = resolve(process.env.CREW_REPO ?? gitToplevel() ?? process.cwd())

// 房间记录落点；roomRoot 不要求是 git 仓库。repoPath 是房间工作文件夹字段。
export const roomRootOf = room => {
  if (typeof room === 'string' || room === undefined || room === null) return projectRoot
  return typeof room.repoPath === 'string' && room.repoPath !== '' ? resolve(room.repoPath) : projectRoot
}

const roomIdOf = room => (typeof room === 'string' ? room : room?.id)

const crewRoot = room => join(roomRootOf(room), '.crew')

export const roomDir = room => join(crewRoot(room), 'rooms', roomIdOf(room))
