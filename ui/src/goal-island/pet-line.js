// 灵宠只说环境状态：不需要人做动作、会自动恢复、一句话就够。
// 允许的只有三类：连接/重连、自动重试、自动恢复。需要拍板/处理/看证据的事，
// 一律留给卡片、岛状态行或证据，灵宠不抢注意力。
// 目前只有“连接”有一等事实：SSE 重连、成员掉线、MCP 中断。
// 自动重试与恢复还没有可读状态，有了只加在这里，不散到视图里。
const AMBIENT_SIGNALS = new Set(['connection', 'mcp'])
const CONNECTION_LINE = '连接中断，正在重连…'

export const petLineOf = (room = null, state = null) => {
  const signal = room?.needsYou ?? null
  // 已经有需要人处理的信号时，灵宠让路。
  if (signal !== null && signal !== undefined && !AMBIENT_SIGNALS.has(signal.kind)) return ''
  if (state?.phase === 'reconnecting' || (signal !== null && signal !== undefined && AMBIENT_SIGNALS.has(signal.kind))) {
    return CONNECTION_LINE
  }
  return ''
}
