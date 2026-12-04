// 从事实日志重建一间房的投影（合同版本、义务、NCR、基线）。
// 用法：npm run data:rebuild -- --room room-xxxx [--round round-xxxx] [--data-dir .data]
import { resolve } from 'node:path'
import { createStore } from '../server/crew/store.js'
import { rebuildRoundProjections } from '../server/crew/rounds/rebuild.js'

const args = process.argv.slice(2)
const option = name => {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}

const dataDir = resolve(option('--data-dir') ?? '.data')
const roomId = option('--room') ?? ''
if (roomId === '') {
  console.error('用法：npm run data:rebuild -- --room room-xxxx [--round round-xxxx] [--data-dir .data]')
  process.exit(2)
}

const store = createStore({ dataDir })
try {
  const room = store.readRoom(roomId)
  if (room === null) {
    console.error(`没有这间房：${roomId}`)
    process.exit(1)
  }
  const roundId = option('--round') ?? room.activeRoundId ?? room.lastRoundId ?? ''
  if (roundId === '') {
    console.error(`这间房没有轮次：${roomId}`)
    process.exit(1)
  }
  const result = rebuildRoundProjections({ db: store.db, roomId, roundId })
  if (result === null) {
    console.error(`没有这一轮：${roundId}`)
    process.exit(1)
  }
  console.log(`重建完成：${roomId} / ${roundId} · 事实 ${result.facts} 条 · 合同版本 ${result.revisions} · 义务 ${result.obligations} · 不合格报告 ${result.ncr}`)
} finally {
  store.db.close()
}
