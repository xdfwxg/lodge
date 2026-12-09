// 一张决策卡：一个问题、2–3 条路、每条路会发生什么、一条推荐。
// 工具、房间状态和界面共用这一份校验；不在聊天文本里解析选项。
export const DECISION_STATUS = Object.freeze({
  open: 'open',
  answered: 'answered',
  cancelled: 'cancelled',
})

// 可逆的决策卡等这么久没人回，就按推荐项继续；不可逆的卡一直等。
// 两分钟是“人不在”，不是“人还在想”：卡上写了推荐项和后果，事后仍可以改。
export const DECISION_DEFAULT_MS = 2 * 60_000

// 这三个 id 是回答通道，不是卡上的选项。
const RESERVED_OPTION_IDS = new Set(['default', 'other', 'cancel'])

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

export const normalizeAskDecision = ({
  id,
  roomId = null,
  roundId = null,
  stage = null,
  source = 'planner',
  input = null,
  at = Date.now(),
} = {}) => {
  const question = text(input?.question, 500)
  if (question === '') return { error: '决策卡要有一个问题。' }
  const raw = Array.isArray(input?.options) ? input.options : []
  if (raw.length < 2 || raw.length > 3) return { error: '决策卡要 2–3 个选项。' }
  const options = []
  const ids = new Set()
  for (const item of raw) {
    const optionId = text(item?.id, 40)
    const title = text(item?.title, 80)
    const effect = text(item?.effect, 240)
    if (optionId === '' || title === '' || effect === '') return { error: '每个选项都要有 id、title 和 effect。' }
    if (!/^[a-z0-9][a-z0-9-]*$/.test(optionId)) return { error: `选项 id 只能用小写字母、数字和 -：${optionId}` }
    if (RESERVED_OPTION_IDS.has(optionId)) return { error: `选项 id 不能用保留字：${optionId}` }
    if (ids.has(optionId)) return { error: `选项 id 重复：${optionId}` }
    ids.add(optionId)
    options.push({ id: optionId, title, effect })
  }
  const recommended = text(input?.recommended, 40)
  if (recommended === '' || !ids.has(recommended)) return { error: '推荐项必须是其中一个选项 id。' }
  // 可逆性决定这张卡会不会一直等人：没有分类就等于让房间无声停住，必须由规划师写明。
  if (typeof input?.reversible !== 'boolean') {
    return { error: '决策卡要标明这条选择能不能事后改（reversible: true / false）。' }
  }
  const reversible = input.reversible
  const defaultAt = reversible ? at + DECISION_DEFAULT_MS : null
  return {
    decision: {
      id: text(id, 80) || `decision-${at}`,
      roomId,
      roundId,
      stage: Number.isInteger(stage) ? stage : null,
      source,
      kind: 'ask',
      question,
      options,
      recommended,
      // 可逆：没人回就按推荐项继续；不可逆：一直等人。
      reversible,
      defaultAt,
      deadline: defaultAt,
      status: DECISION_STATUS.open,
      askedAt: at,
      answer: null,
    },
  }
}

export const answerDecision = (decision, optionId, at = Date.now(), note = '') => {
  if (decision === null || decision === undefined || decision.status !== DECISION_STATUS.open) {
    return { error: '这张决策卡已经不在等你了。' }
  }
  // 卡上的路都不合适时，用户自己写一句；这句就是他要的方向。
  if (optionId === 'other') {
    const written = text(note, 2000)
    if (written === '') return { error: '先写一句你想怎么做。' }
    return {
      decision: {
        ...decision,
        status: DECISION_STATUS.answered,
        answer: { optionId: 'other', text: written, effect: written, at, source: 'user' },
      },
    }
  }
  if (optionId === 'cancel') {
    return {
      decision: {
        ...decision,
        status: DECISION_STATUS.cancelled,
        answer: { optionId: 'cancel', effect: '先不做这一步', at, source: 'user' },
      },
    }
  }
  const byDefault = optionId === 'default'
  const chosen = byDefault
    ? decision.options.find(option => option.id === decision.recommended)
    : decision.options.find(option => option.id === optionId)
  if (chosen === undefined) return { error: '这个选项不在决策卡里。' }
  return {
    decision: {
      ...decision,
      status: DECISION_STATUS.answered,
      answer: {
        optionId: chosen.id,
        effect: chosen.effect,
        at,
        source: byDefault ? 'default' : 'user',
      },
    },
  }
}
