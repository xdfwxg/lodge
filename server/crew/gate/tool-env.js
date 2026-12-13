import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isWithin } from '../workspace/paths.js'
import { remoteResourceRefsOf } from '../html-resources.js'

// 工具的共享环境：房间上下文、成员环境、工作区路径、沙箱执行。
// cwd 和进程环境显式注入，工具测试不需要真的站在成员工作区里。
// 这里只放机制，不放任何工具自己的校验或业务规则。
const CAPTURE_BRIDGE = fileURLToPath(new URL('../../base-capture-bridge.mjs', import.meta.url))
const RUN_BRIDGE = fileURLToPath(new URL('../../base-run-bridge.mjs', import.meta.url))
const shellQuote = value => `'${String(value).replaceAll("'", "'\\''")}'`

export const tailOf = text => String(text ?? '').trim().split('\n').slice(-3).join('\n').slice(-600)

export const parseFacts = text => {
  const line = String(text ?? '').trim().split('\n').filter(Boolean).at(-1) ?? ''
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

const runInSandbox = (baseUrl, payload, timeoutMs = 120_000) => {
  const result = spawnSync(process.execPath, [RUN_BRIDGE], {
    input: JSON.stringify({ baseUrl, payload }),
    encoding: 'utf8',
    timeout: timeoutMs + 5_000,
    maxBuffer: 4 * 1024 * 1024,
  })
  const parsed = parseFacts(result.stdout)
  if (parsed === null) return { status: 0, error: tailOf(result.stderr || result.stdout) }
  return parsed
}

// 复核上下文由 Lodge 写在验收员自己的副本里（.crew/gate-context.json）：这一阶段要覆盖的契约要求。
const gateContextOf = (cwd = process.cwd()) => {
  try {
    const file = join(cwd, '.crew', 'gate-context.json')
    // 软链指到工作区外时不读：门禁上下文只认平台写进这个工作区的那一份。
    if (!isWithin(cwd, file) || !existsSync(file)) return null
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed !== null && typeof parsed === 'object' && (Array.isArray(parsed.requirements) || parsed.environment !== undefined)
      ? parsed
      : null
  } catch {
    return null
  }
}

// 成员环境里的事实：基座声明的地址和渲染器。工具只读它，不猜端口或路径。
// `.lodge/env` 在工作区里，成员能改写；基座地址以平台启动这个进程时给的 env 为准，
// 文件里的值只能补渲染器这类成员侧事实，不能把工具请求带到别的地址。
const memberEnvOf = (cwd = process.cwd(), env = process.env) => {
  const values = {}
  try {
    const envPath = join(cwd, '.lodge', 'env')
    // 文件被换成指到工作区外的软链时不读：成员自己的环境事实也有边界。
    if (!isWithin(cwd, envPath)) throw new Error('env outside workspace')
    const text = readFileSync(envPath, 'utf8')
    for (const line of text.split('\n')) {
      if (line.startsWith('#') || !line.includes('=')) continue
      const at = line.indexOf('=')
      values[line.slice(0, at).trim()] = line.slice(at + 1).trim()
    }
  } catch {}
  const platformBase = typeof env.LODGE_BASE_URL === 'string' ? env.LODGE_BASE_URL.trim() : ''
  if (platformBase !== '') values.LODGE_BASE_URL = platformBase
  return values
}

// 工具的路径只在成员自己的工作区里：输入必须存在且真实路径在根内；输出目录建之前也先验。
const workspacePathOf = (cwd, value, { mustExist = false } = {}) => {
  if (typeof value !== 'string' || value.trim() === '') return null
  const absolute = resolve(cwd, value.trim())
  if (!isWithin(cwd, absolute)) return null
  if (mustExist && !existsSync(absolute)) return null
  return absolute
}

// 交回的 HTML 要能离线打开：样式、字体、图片放在工作区里（或内联），不依赖 CDN。
// 这不是提示词，是提交门：有外链就退回去，执行官在还能改的时候看到。
const offlineVisualIssuesOf = (cwd, files) => {
  const issues = []
  for (const file of files) {
    if (!/\.html?$/i.test(file)) continue
    const path = workspacePathOf(cwd, file, { mustExist: true })
    if (path === null) continue
    let html = ''
    try {
      html = readFileSync(path, 'utf8')
    } catch {
      continue
    }
    const remote = remoteResourceRefsOf(html).slice(0, 6)
    if (remote.length > 0) issues.push({ file, remote })
  }
  return issues
}

const localRenderBin = cwd => {
  const path = join(cwd, '.lodge', 'bin', process.platform === 'win32' ? 'lodge-render.exe' : 'lodge-render')
  return existsSync(path) ? path : null
}

// 基座声明了地址、工作区里又有渲染器副本时，渲染命令交给基座的受限执行：
// 进程树、内存、磁盘和断网都由基座守，MCP 进程不直接跑 agent 的输入。
// 基座给平台 MCP 进程打的“你在回合沙箱里”标记：此时基座回环不可达是已知边界，
// 但渲染器副本就在同一个沙箱里；直接跑它不会比成员自己跑得到更多权限。
// 没有这个标记时绝不本地跑：平台 MCP 若在沙箱外，成员可改的二进制不能直接执行。
const localSandboxedRender = (cwd, bin, argv, timeoutMs) => {
  const run = spawnSync(bin, argv, {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
  })
  if (run.error !== undefined && run.error !== null) {
    return { error: String(run.error.message ?? run.error) }
  }
  if (run.status !== 0) return { error: tailOf(run.stderr || run.stdout) }
  const facts = parseFacts(run.stdout)
  return facts === null ? { error: '渲染没有返回结果' } : { facts }
}

const sandboxRender = ({ cwd, env }, argv, timeoutMs) => {
  const baseUrl = memberEnvOf(cwd, env).LODGE_BASE_URL
  const bin = localRenderBin(cwd)
  if (typeof baseUrl !== 'string' || baseUrl === '' || bin === null) return null
  const command = [bin, ...argv].map(shellQuote).join(' ')
  const result = runInSandbox(
    baseUrl,
    { work: cwd, command, roots: [cwd], timeoutMs },
    timeoutMs,
  )
  if (result.status === 0) {
    // 沙箱里的平台工具连不上基座：走同一个沙箱里的渲染器副本，而不是把基座端口放开。
    if (env.LODGE_IN_TURN_SANDBOX === '1') {
      return localSandboxedRender(cwd, bin, argv, timeoutMs)
    }
    return { error: result.error ?? '基座连不上' }
  }
  if (result.status !== 200) return { error: tailOf(result.body) }
  const run = parseFacts(result.body)
  if (run === null) return { error: '基座没有返回结果' }
  if (run.code !== 0) return { error: tailOf(run.stderr || run.stdout) }
  const facts = parseFacts(run.stdout)
  return facts === null ? { error: '渲染没有返回结果' } : { facts }
}

const postCapture = (baseUrl, payload, timeoutMs = 120_000) => {
  const result = spawnSync(process.execPath, [CAPTURE_BRIDGE], {
    input: JSON.stringify({ baseUrl, payload }),
    encoding: 'utf8',
    timeout: timeoutMs + 5_000,
    maxBuffer: 4 * 1024 * 1024,
  })
  const parsed = parseFacts(result.stdout)
  if (parsed === null) return { status: 0, error: tailOf(result.stderr || result.stdout) }
  return parsed
}

const claimFileOf = cwd => join(cwd, '.crew', 'claim.json')

const readClaim = (cwd = process.cwd()) => {
  try {
    const file = claimFileOf(cwd)
    if (!isWithin(cwd, file)) return null
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

export const createToolEnv = ({ cwd = process.cwd(), env = process.env } = {}) => ({
  cwd,
  env,
  gateContext: () => gateContextOf(cwd),
  memberEnv: () => memberEnvOf(cwd, env),
  workspacePath: (value, options) => workspacePathOf(cwd, value, options),
  offlineVisualIssues: files => offlineVisualIssuesOf(cwd, files),
  claimFile: () => claimFileOf(cwd),
  readClaim: () => readClaim(cwd),
  sandboxRender: (argv, timeoutMs) => sandboxRender({ cwd, env }, argv, timeoutMs),
  postCapture: (baseUrl, payload, timeoutMs) => postCapture(baseUrl, payload, timeoutMs),
})

// tools/list 的可用性判断和工具执行读同一份上下文，不另起一份解析。
export { gateContextOf as readGateContext, memberEnvOf as readMemberEnv }
