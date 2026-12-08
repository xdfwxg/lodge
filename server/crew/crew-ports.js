import { existsSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { roomDir, roomRootOf, workspaceRoot } from './paths.js'
import { writeConclusion, writeDiagnostic, writeGoal, writeProgress } from './room-repo.js'
import { writeMemberEnv } from './members/env.js'
import { createRoomMemory } from './memory.js'
import { defaultWorkspace, workspaceById, workspaceProvider } from './workspace/index.js'
import { setGitRunner } from './workspace/git.js'
import { captureHtml, setCaptureRunner } from './screenshot.js'
import { setCommandRunner } from './command-runner.js'

// 应用层只依赖这组端口；具体存储/工作区/运行时实现只在组合根装配。
export const createCrewPorts = ({
  memoryRoot,
  browserMcp = null,
  desktopMcp = null,
  attachments = null,
  roleSkills = { ready: () => true },
  runSandboxed = null,
  runGitSync = null,
  capture = null,
  render = null,
  renderSvg = null,
  auditPng = null,
  baseUrl = '',
} = {}) => {
  // 平台执行 agent 写的命令只有一个出口：基座的受限执行。
  if (typeof runSandboxed === 'function') {
    // 跑命令的根就是这次的工作目录：和 git/截图一样由产品声明。
    setCommandRunner(({ cwd, command }) => runSandboxed({ work: cwd, command, roots: [cwd] }))
  }
  // 工作区的 git 也只走基座：产品说目录和参数，基座在边界里跑。
  if (typeof runGitSync === 'function') {
    setGitRunner(({ work, args, roots, timeoutMs }) => runGitSync({ work, args, roots, timeoutMs }))
  }
  // 截图渲染也只走基座登记的执行者。
  if (typeof capture === 'function') setCaptureRunner(capture)
  return {
  browserMcp,
  desktopMcp,
  attachments,
  roleSkills,
  // 基座地址：判定工具把它放进 MCP 进程环境，不信任成员可写的 .lodge/env。
  baseUrl,
  // 建房时把渲染能力记成房间事实；成员环境和任务包读同一份声明。
  renderInfo: render,
  // 截图只留“截哪份、放哪里”；渲染由基座登记的执行者跑（本机没浏览器时回 null）。
  screenshots: {
    capture: captureHtml,
    ...(typeof renderSvg === 'function' ? { render: renderSvg } : {}),
    ...(typeof auditPng === 'function' ? { audit: auditPng } : {}),
  },
  roomFiles: {
    writeGoal,
    writeProgress,
    writeConclusion,
    writeDiagnostic,
    roomDir,
    roomRootOf,
  },
  memory: createRoomMemory({ root: memoryRoot ?? join(process.cwd(), '.data', 'memory') }),
  workspace: {
    provider: workspaceProvider,
    byId: workspaceById,
    default: defaultWorkspace,
    root: workspaceRoot,
    // 渲染能力是基座声明的事实；写成员环境时再问一次，基座晚起来也能拿到。
    writeMemberEnv: async options => writeMemberEnv({
      ...options,
      render: typeof render === 'function' ? await render() : render,
      baseUrl,
    }),
    exists: path => existsSync(path),
    remove: path => rmSync(path, { recursive: true, force: true }),
    // 真实路径：符号链接要落到它指向的地方，读文件前的包含关系判断才靠得住。
    realpath: path => { try { return realpathSync.native(path) } catch { return null } },
  },
  files: {
    exists: path => existsSync(path),
    read: path => readFileSync(path),
    list: path => readdirSync(path),
    isDirectory: path => statSync(path).isDirectory(),
    mtimeMs: path => statSync(path).mtimeMs,
    remove: path => rmSync(path, { recursive: true, force: true }),
    // 真实路径：符号链接要落到它指向的地方，读文件前的包含关系判断才靠得住。
    realpath: path => { try { return realpathSync.native(path) } catch { return null } },
  },
  }
}
