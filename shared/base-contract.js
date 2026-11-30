// 基座 → Lodge 的接缝契约：帧、hello、游标只有这一份形状定义。
// Rust 端按同一套规则发；真实基座的契约测试把收到的每条帧交给这里的校验器，
// 两边漂移在测试里当场红，而不是等到某个房间按字段猜错、静默丢一条消息。

// 基座实际会发出的帧种类。`message.patch` 是旧基座的历史种类，现在的基座不产它，也不再认。
export const BASE_FRAME_KINDS = Object.freeze(['message', 'runtime', 'group'])

const objectOf = value => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null)
const textOf = value => (typeof value === 'string' ? value : '')

// 一条帧属于哪个线程：message 直接带 threadId，runtime 在 event 里，group 在 group 里。
// 基座的线程过滤（base-rs/src/events.rs 的 frame_thread）读的是同一份规则。
export const frameThread = frame => {
  const value = objectOf(frame)
  if (value === null) return null
  const thread = textOf(value.threadId)
  if (thread !== '') return thread
  const event = objectOf(value.event)
  if (event !== null && textOf(event.threadId) !== '') return event.threadId
  const group = objectOf(value.group)
  if (group !== null && textOf(group.threadId) !== '') return group.threadId
  return null
}

// 这帧缺什么：null 表示合法。校验只看形状——内容对不对是业务的事，形状不对是接缝的事。
export const frameIssue = frame => {
  const value = objectOf(frame)
  if (value === null) return 'not-an-object'
  if (!BASE_FRAME_KINDS.includes(value.kind)) return 'unknown-kind'
  if (value.kind === 'message') {
    const message = objectOf(value.message)
    if (message === null || textOf(message.id) === '') return 'message-missing-id'
  }
  if (value.kind === 'runtime') {
    const event = objectOf(value.event)
    if (event === null || textOf(event.type) === '') return 'runtime-missing-type'
  }
  if (value.kind === 'group') {
    const group = objectOf(value.group)
    if (group === null || textOf(group.id) === '') return 'group-missing-id'
  }
  // 没有线程的帧没法送给任何房间：按缺字段处理，不当成“给所有人”。
  if (frameThread(value) === null) return 'missing-thread'
  return null
}

export const isBaseFrame = frame => frameIssue(frame) === null

// 流开头那帧 hello：没有 id，只有游标和“是不是接着上次”。
export const helloOf = value => {
  const hello = objectOf(value)
  if (hello === null || hello.kind !== 'hello') return null
  return {
    cursor: textOf(hello.cursor) === '' ? null : hello.cursor,
    resumed: hello.resumed === true,
  }
}

// 游标的格式只有一处：`streamId:seq`。seq 是十进制正整数；流 id 里不允许冒号。
export const parseBaseCursor = value => {
  const text = textOf(value)
  const cut = text.lastIndexOf(':')
  if (cut <= 0 || cut === text.length - 1) return null
  const streamId = text.slice(0, cut)
  const seq = text.slice(cut + 1)
  if (!/^\d+$/.test(seq)) return null
  return { streamId, seq: Number(seq) }
}

export const formatBaseCursor = ({ streamId, seq } = {}) => {
  const id = textOf(streamId)
  if (id === '' || id.includes(':')) return null
  if (!Number.isSafeInteger(seq) || seq < 0) return null
  return `${id}:${seq}`
}
