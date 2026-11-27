import * as log from '../../../log.js'
import { ROOM_STATE } from '../../../../../shared/states.js'
import { stuckDeliverableStage } from '../runtime/state-guard.js'

// 卡住的房间不会自己写库，所以不变量挂在写点上永远看不到它。
// 这里定期扫一遍活着的房间：只发现、只记录，不替人做任何决定。
export const createStuckAudit = ({ store, now = () => Date.now(), idleMs = 120_000, warn = message => log.warn(message) }) => {
  const reported = new Set()
  const audit = () => {
    const stuck = []
    for (const room of store.readRooms()) {
      if (room?.roomType !== 'studio' || room?.state !== ROOM_STATE.active) continue
      // 交接记录存在 assignments 表里，房间快照不带；不查表会把“复核正在进行”误判成没人管。
      const assignments = [
        ...(Array.isArray(room.assignments) ? room.assignments : []),
        ...(store.readAssignments?.(room.id, { limit: 200 }) ?? []),
      ]
      const index = stuckDeliverableStage({ ...room, assignments }, { now: now(), idleMs })
      if (index === null) {
        reported.delete(room.id)
        continue
      }
      stuck.push({ roomId: room.id, stage: index })
      if (reported.has(room.id)) continue
      reported.add(room.id)
      const reason = `第 ${index + 1} 步在做，但没有任何在跑或等人的交接`
      warn(`[state] ${room.id}: ${reason}`)
      // 只在日志里说等于没说：房间里也要有一句，人打开就能看到哪里停住了。
      try {
        store.appendMessage?.(room.id, {
          kind: 'system',
          text: `第 ${index + 1} 步停住了：没有在跑的回合，也没有等着的交接。可以点重做，或告诉我下一步做什么。`,
          meta: { kind: 'stall', stage: index },
        })
      } catch {}
      try {
        store.appendEvent(room.id, 'state.violation', { violations: [reason], drift: [], source: 'audit' })
      } catch {}
    }
    return stuck
  }
  return { audit, reported }
}
