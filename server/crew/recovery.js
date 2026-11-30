import { readEventLog, readTranscript } from './room-repo.js'

// SQLite 是真相。启动时只补“日志写成功、库没写进去”的崩溃窗口；
// 已有的消息绝不从日志覆盖，避免旧流式片段盖掉最终版本。
export const recoverMessages = (store, { rooms = store.readRooms() } = {}) => {
  let recovered = 0
  let events = 0
  const roomsWithoutTranscript = []
  for (const room of rooms) {
    if (room.demo === true) continue
    let lines = []
    try {
      lines = readTranscript(room)
    } catch {
      roomsWithoutTranscript.push(room.id)
      continue
    }
    const byId = new Map()
    for (const message of lines) byId.set(message.id, message)
    // 只补库里还没有、而且比库里最新的还新的那一段：那是崩溃窗口。
    // 更旧的只可能是被裁剪过的历史，塞回去会让它们拿到新的 seq 顶掉更新的记录。
    const messageFloor = store.latestMessageAt?.(room.id) ?? null
    for (const message of byId.values()) {
      if (messageFloor !== null && Number.isFinite(Number(message.ts)) && Number(message.ts) < messageFloor) continue
      if (store.recoverMessage({ ...message, roomId: room.id }) !== null) recovered += 1
    }
    try {
      const eventFloor = store.latestEventAt?.(room.id) ?? null
      const eventById = new Map()
      for (const event of readEventLog(room)) eventById.set(event.id, event)
      for (const event of eventById.values()) {
        if (eventFloor !== null && Number.isFinite(Number(event.at)) && Number(event.at) < eventFloor) continue
        if (store.recoverEvent({ ...event, roomId: room.id }) !== null) events += 1
      }
    } catch {}
  }
  return { recovered, events, roomsWithoutTranscript }
}
