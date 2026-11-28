// 在用户终端里安装一台还没装的 Agent：命令只来自目录，不来自渲染层；
// 是否执行由主进程弹一张确认卡决定，执行开在用户的 Terminal 里，输出他看得见。
import { AGENT_CATALOG } from '../shared/agent-catalog.js'

const BY_ID = new Map(AGENT_CATALOG.map(item => [item.id, item]))

/// 只认目录里的 id：渲染层传什么都不能变成一条任意命令。
export const installCommandOf = id => {
  const item = BY_ID.get(String(id ?? ''))
  return typeof item?.install === 'string' && item.install.trim() !== '' ? item.install : null
}

export const installEntryOf = id => BY_ID.get(String(id ?? '')) ?? null

/// AppleScript 字符串转义：命令来自目录，仍然按字符串处理，不拼裸命令。
export const applescriptString = value => `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`

export const terminalScript = command => `tell application "Terminal"
  activate
  do script ${applescriptString(command)}
end tell`

/// 在用户的终端里跑；其它平台先如实说不支持，不偷偷换一种执行方式。
export const runInTerminal = ({ command, platform = process.platform, exec = null }) => {
  if (typeof command !== 'string' || command.trim() === '') {
    return { ok: false, error: '没有可执行的安装命令' }
  }
  if (platform !== 'darwin') {
    return { ok: false, error: '现在只在 macOS 上支持在终端里安装；先把命令复制到终端运行' }
  }
  if (typeof exec !== 'function') {
    return { ok: false, error: '桌面壳没有提供执行入口' }
  }
  try {
    exec('osascript', ['-e', terminalScript(command)])
    return { ok: true }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) }
  }
}
