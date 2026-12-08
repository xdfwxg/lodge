import * as log from '../log.js'
import { fileURLToPath } from 'node:url'
import { GATE_SERVER_NAME } from '../../../shared/gate.js'

const SERVER_FILE = fileURLToPath(new URL('./mcp-server.js', import.meta.url))
// 服务器脚本在产品目录里：严格档要放行这个读根，否则服务器起不来、工具一调就错。
// 只声明这一个目录（产品自己的代码），外部的 MCP 服务器没有这一条。
const READ_ROOT = fileURLToPath(new URL('../../../', import.meta.url))
let ready = null
// 平台自己的事实（基座地址）走进程环境，不靠成员可写的 .lodge/env。
// 组合根启动时设置一次；没设置时工具仍读文件，只用于成员侧渲染器这类事实。
let platformEnv = {}

export const setGatePlatformEnv = env => {
  platformEnv = env !== null && typeof env === 'object'
    ? Object.fromEntries(Object.entries(env).filter(([, value]) => typeof value === 'string' && value !== ''))
    : {}
  ready = null
}

// 内置工具只注册一次；失败时下一次建房再试，房间仍可退回文本判定。
export const ensureGateServer = async engine => {
  if (ready !== null) return ready
  ready = (async () => {
    if (typeof engine?.mcp?.list !== 'function' || typeof engine.mcp.create !== 'function') return false
    const listed = await engine.mcp.list()
    const servers = Array.isArray(listed) ? listed : listed?.servers ?? []
    const existing = servers.find(server => server?.name === GATE_SERVER_NAME)
    const hasPlatformEnv = Object.keys(platformEnv).length > 0
    if (existing !== undefined) {
      const commandChanged = typeof existing.command === 'string' &&
        (existing.command !== process.execPath ||
          (Array.isArray(existing.args) ? existing.args[0] : undefined) !== SERVER_FILE)
      const rootsChanged = !Array.isArray(existing.readRoots) ||
        existing.readRoots.length !== 1 || existing.readRoots[0] !== READ_ROOT
      const unmarked = existing.gated !== false
      try {
        if ((commandChanged || unmarked || rootsChanged || hasPlatformEnv) && typeof engine.mcp.update === 'function') {
          await engine.mcp.update(GATE_SERVER_NAME, {
            command: process.execPath,
            args: [SERVER_FILE],
            enabled: true,
            // 平台自己的服务器：不过外部 MCP 网关（基座按这个字段决定，不认名字）。
            gated: false,
            readRoots: [READ_ROOT],
            ...(hasPlatformEnv ? { env: platformEnv } : {}),
          })
        } else if (existing.enabled === false && typeof engine.mcp.patch === 'function') {
          await engine.mcp.patch(GATE_SERVER_NAME, { enabled: true })
        }
      } catch (error) {
        log.warn(`[lodge] 判定工具没能更新：${error?.message ?? error}`)
      }
      return true
    }
    const created = await engine.mcp.create({
      name: GATE_SERVER_NAME,
      command: process.execPath,
      args: [SERVER_FILE],
      enabled: true,
      gated: false,
      readRoots: [READ_ROOT],
      ...(hasPlatformEnv ? { env: platformEnv } : {}),
    })
    const added = Array.isArray(created) ? created : created?.servers ?? []
    const server = added.find(item => item?.name === GATE_SERVER_NAME)
    // 基座新建的 MCP 服务默认停用；建完立刻打开，否则成员拿不到工具。
    if (server?.enabled === false && typeof engine.mcp.patch === 'function') {
      await engine.mcp.patch(GATE_SERVER_NAME, { enabled: true })
    }
    return true
  })().catch(error => {
    ready = null
    throw error
  })
  return ready
}

// 只有规划和验收需要提交判定；执行官不加载这个工具。
export const roomToolsFor = member => {
  const kind = member?.roleKind ?? member?.role
  // 执行官也挂同一个服务，但只放行 submit_work：结果要有一个结构性出口，文字不是出口。
  return kind === 'lead' || kind === 'planner' || kind === 'verifier' || kind === 'executor'
    ? [GATE_SERVER_NAME]
    : []
}
