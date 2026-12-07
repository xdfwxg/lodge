// 用法：npm run text:usage [-- --data-dir .data --root . --json]
// 读出房间里真实的 read 活动，列出 agent-facing 文字里哪些从没被打开过。
// 只读数据库；不删任何文件。自动加载的 CLAUDE.md/AGENTS.md/技能单独标出。
import { DatabaseSync } from 'node:sqlite'
import { join, resolve } from 'node:path'
import { agentTextFilesOf, readEventsOf, usageReportOf } from './agent-text-usage-lib.mjs'

const args = process.argv.slice(2)
const option = (name, fallback) => {
  const at = args.indexOf(name)
  const value = at >= 0 ? args[at + 1] : undefined
  return typeof value === 'string' && !value.startsWith('--') ? value : fallback
}
const dataDir = resolve(option('--data-dir', process.env.CREW_DATA_DIR ?? '.data'))
const root = resolve(option('--root', '.'))
const asJson = args.includes('--json')

const files = agentTextFilesOf(root)
let messages = []
let rooms = []
try {
  const db = new DatabaseSync(join(dataDir, 'crew.db'), { readOnly: true })
  try {
    messages = db.prepare('SELECT room_id, payload FROM messages').all().map(row => ({
      ...JSON.parse(row.payload),
      roomId: row.room_id,
    }))
    rooms = db.prepare('SELECT payload FROM room').all().map(row => JSON.parse(row.payload))
  } finally {
    db.close()
  }
} catch (error) {
  console.error(`读不到房间数据（${dataDir}/crew.db）：${error?.message ?? error}`)
  process.exit(1)
}

const roots = [...new Set(rooms.flatMap(room => [
  room?.repoPath,
  ...Object.values(room?.worktrees ?? {}),
]).filter(value => typeof value === 'string' && value !== ''))]
const reads = readEventsOf(messages, roots)
const rows = usageReportOf({ files, reads })

const bytesOf = items => items.reduce((total, item) => total + item.bytes, 0)
// 指令型文本（注入或工具可见）才按“没读”删；参考文档只报事实。
const instructions = rows.filter(row => row.kind !== 'reference')
const references = rows.filter(row => row.kind === 'reference')
const never = instructions.filter(row => row.status === 'never')
const opened = instructions.filter(row => row.status === 'opened')
const auto = instructions.filter(row => row.status === 'auto')

if (asJson) {
  console.log(JSON.stringify({
    root,
    dataDir,
    files: rows.length,
    bytes: bytesOf(rows),
    reads: reads.length,
    rows: rows.map(row => ({ ...row, lastAt: row.lastAt === null ? null : new Date(row.lastAt).toISOString() })),
  }, null, 2))
} else {
  const kb = bytes => `${(bytes / 1024).toFixed(1)} KB`
  console.log(`agent text: ${root}`)
  console.log(`  ${rows.length} 个文件 · ${kb(bytesOf(rows))} · 读到 ${reads.length} 次`)
  console.log(`  指令型：${instructions.length} 个 · 从未打开 ${never.length} 个（${kb(bytesOf(never))}） · 自动加载 ${auto.length} 个（需盲测）`)
  console.log(`  参考文档（不注入成员）：${references.length} 个 · ${kb(bytesOf(references))}`)
  if (never.length > 0) {
    console.log('\n从未打开：')
    for (const row of never) console.log(`  ${kb(row.bytes).padStart(9)}  ${row.path}`)
  }
  if (opened.length > 0) {
    console.log('\n打开过：')
    for (const row of opened) {
      const last = row.lastAt === null ? '' : ` · 最近 ${new Date(row.lastAt).toISOString().slice(0, 10)}`
      console.log(`  ${String(row.reads).padStart(4)} 次 / ${row.rooms} 间房${last}  ${row.path}`)
    }
  }
  if (auto.length > 0) {
    console.log('\n自动加载（不能按“没打开”删）：')
    for (const row of auto) console.log(`  ${kb(row.bytes).padStart(9)}  ${row.path}`)
  }
  if (references.length > 0) {
    console.log('\n参考文档（给人/写代码的 agent；房间成员不读不等于没用）：')
    for (const row of references) {
      console.log(`  ${kb(row.bytes).padStart(9)}  ${row.reads > 0 ? `读到 ${row.reads} 次 · ` : ''}${row.path}`)
    }
  }
}
