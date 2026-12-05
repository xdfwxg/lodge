import * as log from './log.js'
// 时间线只说人需要知道的那一句；原始错误留在 meta 和日志里，需要时再查。
// 需要人处理的错误要看得见；自动重试、后台噪音不进时间线，避免让人操心。
import { redactSecrets } from '../../shared/secrets.js'

// show：这条消息要不要占主时间线、算作“等你”。由调用方声明，不再从文案里猜——
// 文案一改，可见性就跟着悄悄变。默认给人看；只有明确的后台账本消息才传 false。
export const systemNotice = ({ store, roomId, text, error, meta = {}, show = true }) => {
  const detail = error === undefined || error === null ? '' : redactSecrets(error?.message ?? error).trim()
  if (detail !== '') log.warn(`[lodge] ${text}：${detail}`)
  return store.appendMessage(roomId, {
    kind: 'system',
    text,
    meta: {
      // 可见性由这个入口负责：调用方传进来的 meta 不能把 kind/show 改回去，
      // 否则 helper 又会静默造出一条谁都看不见的“通知”。
      ...meta,
      kind: 'notice',
      show: show === true,
      ...(detail === '' ? {} : { detail: detail.slice(0, 500) }),
    },
  })
}
