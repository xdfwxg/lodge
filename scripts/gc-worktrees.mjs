// 回收“房间已经删了、副本还在”的目录。删房有意保留工作副本（用户的东西不替人删），
// 但没有任何东西会告诉人它们占了多少磁盘——这个脚本就是那个出口：默认干跑，--apply 才删。
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// 房间短 id 是 uuid 的前 8 位：目录只可能是 <short> 或 room-<short>。
// 名字不像房间副本的目录一律不碰——这是别人的文件夹，不是孤儿。
const SHORT = /^[0-9a-f]{8}$/i
const roomShortOf = name => {
  const value = String(name ?? '')
  if (SHORT.test(value)) return value
  if (value.startsWith('room-') && SHORT.test(value.slice(5))) return value.slice(5)
  return null
}

// 纯函数：哪些目录是没有房间认领的副本（只认房间短号的命名）。
export const orphanDirsOf = ({ dirs, roomIds, root }) => {
  const claimed = new Set()
  for (const id of roomIds ?? []) {
    const short = String(id).replace(/^room-/, '')
    claimed.add(short)
    claimed.add(String(id))
  }
  return (dirs ?? [])
    .filter(name => roomShortOf(name) !== null)
    .filter(name => !claimed.has(name) && !claimed.has(`room-${name}`))
    .map(name => join(root, name))
}

const main = () => {
  const help = process.argv.includes('--help') || process.argv.includes('-h')
  const apply = process.argv.includes('--apply')
  if (help) {
    console.log(`Lodge 副本回收

  用法：
    npm run gc:worktrees             干跑，列出没人认领的副本目录和大小
    npm run gc:worktrees -- --apply  真正删除（默认只删房间记录已经不存在的目录）
    npm run gc:worktrees -- --dir <path>

  只回收 <dir>/<short> 和 <dir>/room-<short>（短号是 8 位十六进制）这种按房间短号命名的目录；
别的目录一律不碰，只会在输出里列出来提醒。`)
    process.exit(0)
  }

  const dirAt = process.argv.indexOf('--dir')
  const root = resolve(
    dirAt >= 0 && typeof process.argv[dirAt + 1] === 'string'
      ? process.argv[dirAt + 1]
      : (process.env.CREW_WORKTREE_ROOT ?? join(homedir(), 'CrewWorktrees')),
  )
  if (!existsSync(root)) {
    console.log(`没有这个目录：${root}`)
    process.exit(0)
  }

  const dbPath = process.env.CREW_DB ?? fileURLToPath(new URL('../.data/crew.db', import.meta.url))
  let roomIds = []
  if (existsSync(dbPath)) {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    roomIds = db.prepare('SELECT id FROM room').all().map(row => row.id)
    db.close()
  } else {
    console.error(`读不到房间记录：${dbPath}（先确认数据目录；不确定就别加 --apply）`)
    process.exit(1)
  }

  const dirs = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
  const orphans = orphanDirsOf({ dirs, roomIds, root })
  // 不像房间副本的目录：列出来提醒，永远不动。
  const unrecognized = dirs.filter(name => !name.startsWith('.') && !orphans.includes(join(root, name)) && roomShortOf(name) === null)
  if (unrecognized.length > 0) {
    console.log(`这些目录不像房间副本，没有动：${unrecognized.map(name => join(root, name)).join('、')}`)
  }
  if (orphans.length === 0) {
    console.log(`副本目录都还有人认领：${root}`)
    process.exit(0)
  }

  const sizeOf = dir => {
    let total = 0
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) total += sizeOf(path)
      else {
        try { total += statSync(path).size } catch {}
      }
    }
    return total
  }
  const bytes = orphans.reduce((sum, path) => sum + sizeOf(path), 0)
  console.log(`${orphans.length} 个没人认领的副本目录，约 ${(bytes / 1024 / 1024).toFixed(1)} MB：`)
  for (const path of orphans) console.log(`  ${path}`)

  if (!apply) {
    console.log('\n干跑：加 --apply 才删除。')
    process.exit(0)
  }
  for (const path of orphans) {
    try {
      rmSync(path, { recursive: true, force: true })
      console.log(`删除 ${path}`)
    } catch (error) {
      console.error(`删不掉 ${path}：${error?.message ?? error}`)
      process.exitCode = 1
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
