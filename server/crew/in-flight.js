// 「平台手上还有没有活」只有这一份定义。界面判“停没停”、复核判“要不要催”都读它，
// 不各写一遍——各写一遍就会出现“卡上说等人、平台其实在干活”。

// 交接列表是“有没有活”的输入，必须是显式给的：presentRoom 造的房间永远带着它，
// 对账器先合并好再问。缺字段不等于没有交接——以前用 `?? []` 兜底，换一个直接调用的人
// 就会得到“没人干活”的错误结论（房间晾住的同一类问题）。
const assignmentsOf = room => {
  if (!Array.isArray(room?.assignments)) {
    throw new Error('交接列表要显式给：用 presentRoom 造房间，或先合并好 room.assignments 再问')
  }
  return room.assignments
}

// 硬事实：有人在跑、有派工在路上、有成员在忙。
export const platformBusy = room => {
  const assignments = assignmentsOf(room)
  return (room?.turnQueue ?? []).some(item => item?.state === 'running') ||
    (room?.busyMembers ?? []).length > 0 ||
    // created 也算：交接已经建出来、正在发给成员的那一下也是平台手上的活。
    assignments.some(item => ['created', 'sent', 'working'].includes(item.status))
}

// 一条“在做”的声明也要有到期时间：交接发出去以后，那位成员要么在忙、要么这条之后有过动静。
// 都没有、又过了远超正常派活的时间（正常是几秒），就不是“在做”，是丢了——
// 不认这条，一份停住的交接会让房间一直显示进行中（真房：重派被去重吞掉，晾了十五分钟才等到租约超时）。
export const LOST_DISPATCH_MS = 2 * 60_000

export const lostAssignmentOf = (room, messages = [], now = Date.now()) => {
  const busy = new Set(room?.busyMembers ?? [])
  const running = new Set((room?.turnQueue ?? [])
    .filter(item => item?.state === 'running')
    .map(item => item?.memberId))
  const open = assignmentsOf(room).filter(item => (
    ['created', 'sent', 'working'].includes(item.status)
  ))
  const isVerifier = id => (room?.members ?? []).some(member => member.id === id && (member.roleKind === 'verifier' || member.role === 'verifier'))
  for (const item of open) {
    // 验收员的复核由复核会话自己收口：这里结构上不参与，避免“还在复核”被判成派单丢了。
    if (isVerifier(item.toMemberId)) continue
    const at = Number(item.sentAt ?? item.createdAt) || 0
    if (at <= 0 || now - at < LOST_DISPATCH_MS) continue
    // 成员在忙、或者这一位确实有一个回合在跑：都是“接上了”。
    if (typeof item.toMemberId === 'string' && (busy.has(item.toMemberId) || running.has(item.toMemberId))) continue
    // 沉默从“最后一次动静”算起，不是从派活那一刻：成员回过一句、但没交回，也算还在动的那一阵；
    // 之后一直没动静才叫丢了。只按“派出去之后有没有出现过”算，一次回复就能把这一拍永久算成在做。
    const lastSign = messages
      .filter(message => (
        message?.authorId === item.toMemberId &&
        Number(message.ts) >= at &&
        message.meta?.authorKind !== 'system'
      ))
      .reduce((latest, message) => Math.max(latest, Number(message.ts) || 0), at)
    if (now - lastSign >= LOST_DISPATCH_MS) return item
  }
  return null
}

// 基座的 working 标记有时比工具活动晚一拍；最近的工具活动也算这一回合还在跑。
// 只用来压掉基于旧证据的“验收员在看/待重做”，不压人的交接、阻塞和超时。
export const RECENT_ACTIVITY_MS = 2 * 60_000
export const recentlyActive = (room, messages, index) => {
  if (platformBusy(room)) return true
  // 退回之后到执行官第一次动手之间有几秒空档，那时不能闪一张“待重做”给人。
  if (assignmentsOf(room).some(item => (
    item.stageIndex === index && ['sent', 'working'].includes(item.status)
  ))) return true
  const now = Date.now()
  return (messages ?? []).some(message => (
    message.kind === 'activity' &&
    Number.isFinite(message.ts) &&
    now - message.ts < RECENT_ACTIVITY_MS
  ))
}
