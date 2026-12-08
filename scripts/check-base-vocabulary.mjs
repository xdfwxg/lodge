// 基座不认上层的词：房间、阶段、角色、验收、证据、判定工具。
// 约定写成门禁，靠 grep 拦，不靠自觉——上一处泄漏就是一条注释和一次默认命名。
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = new URL('../base-rs/src/', import.meta.url).pathname
// `_` 也算词的边界：`a_planner_turn` 里的 planner 同样是上层的词，只是藏在下划线后面。
const WORDS = /(^|[^A-Za-z0-9])(room|rooms|stage|stages|studio|planner|verifier|executor|acceptance|evidence|lodge_gate|crew|signoff|delivery)([^A-Za-z0-9]|$)/i
// 明确登记的一行：基座测试可以拿产品脚本当被测对象，写作时标出来，不靠猜。
const ALLOWED = 'base-vocab-ok'
const FILES = /\.(rs|mjs)$/

const walk = dir => readdirSync(dir).flatMap(name => {
  const path = join(dir, name)
  return statSync(path).isDirectory() ? walk(path) : (FILES.test(name) ? [path] : [])
})

const hits = []
for (const file of walk(ROOT)) {
  const lines = readFileSync(file, 'utf8').split('\n')
  lines.forEach((line, index) => {
    if (line.includes(ALLOWED)) return
    if (WORDS.test(line)) hits.push(`${relative(ROOT, file)}:${index + 1}: ${line.trim().slice(0, 120)}`)
  })
}

if (hits.length > 0) {
  console.error('base vocabulary: 基座里出现了上层的词：')
  for (const hit of hits) console.error(`  ${hit}`)
  console.error('基座只认自己的词：bot、group、thread、turn、message、usage、lease、card。')
  process.exit(1)
}
console.log('base vocabulary: ok（基座不认房间、阶段、角色、验收、判定工具和产品目录）')
