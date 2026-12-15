import * as log from './log.js'
import { redactSecrets } from '../../shared/secrets.js'

// 基座把好几种“开不了回合”都回成 409：回合还在跑、成员被叫停、自检或边界拒绝。
// 只有“这一轮还在跑”是暂时忙碌，可以等它空出来；其余的要把真实原因抛回给用户。
export const isBusyRefusal = error => (
  Number(error?.status) === 409 &&
  /这一轮还在跑|\bbusy\b|this channel is working|waiting on you|finish that turn first|stop that turn first/i.test(String(error?.message ?? error ?? ''))
)

// 服务把原因写在 {"error": "…"} 里：这是它最具体的一句话，比状态码更值得信。
const reasonOf = raw => {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return ''
  try {
    const body = JSON.parse(raw.slice(start, end + 1))
    return typeof body?.error === 'string' ? body.error.trim() : ''
  } catch {
    return ''
  }
}

// 服务错误对用户只说中文原因：接口路径、状态码和原始英文留在日志里。
export const plainRuntimeError = error => {
  const raw = redactSecrets(error?.message ?? error ?? '')
  const reason = reasonOf(raw)
  // 边界拒绝是永久事实：说清“位置不对”，不给“稍后再试”的错觉。
  if (/指到了声明根外|不在声明范围内|没有声明可执行的工作根/.test(reason)) {
    log.warn(`[lodge] 服务拒绝：${reason}`)
    return '这个位置不在允许的工作文件夹里；这一步先停在这里'
  }
  // 服务已经用中文说了原因：原样交给用户，不再按状态码猜一遍。
  if (/[一-鿿]/.test(reason)) return reason
  if (/this channel is working|waiting on you|finish that turn first/i.test(raw)) {
    return '房间正在做事，等这一轮结束再试'
  }
  if (/must come from the desktop app|paired device/i.test(raw)) {
    return '这个 Lodge 服务属于另一个桌面应用，当前 Lodge 不能改它'
  }
  if (/401|unauthorized|invalid api key|not logged in|run \/login/i.test(raw)) {
    return 'Agent 没有登录，先登录再试'
  }
  if (/skills library is not enabled/i.test(raw)) return '这个成员还没有开技能；先把技能留空，或换一个能用技能的成员'
  if (/423|locked/i.test(raw)) return 'Lodge 服务暂时被占用，稍后再试'
  if (/403|forbidden/i.test(raw)) {
    log.warn(`[lodge] 服务拒绝：${raw}`)
    return 'Lodge 服务没有接受这次操作；这一步先停在这里'
  }
  if (/404|not found/i.test(raw)) return 'Lodge 服务里找不到对应的记录'
  const botLimit = /limited to (\d+) bots/i.exec(raw)
  if (botLimit !== null) return `成员名额已满（${botLimit[1]} 个）；先删掉不用的旧房间再建新房`
  if (/409|conflict/i.test(raw)) return '房间状态已经变化，刷新后再试'
  if (/ECONNREFUSED|ECONNRESET|fetch failed|socket hang up|aborted|timeout/i.test(raw)) {
    return 'Lodge 服务没有响应，稍后再试'
  }
  if (/[\u4e00-\u9fff]/.test(raw)) return raw
  log.warn(`[lodge] 服务错误：${raw}`)
  return 'Lodge 服务出了点问题，稍后再试'
}
