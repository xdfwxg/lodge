// 基座不认上层的词：房间、阶段、角色、验收、证据、判定工具。
// 约定写成门禁，靠 grep 拦，不靠自觉——上一处泄漏就是一条注释和一次默认命名。
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = new URL('../base-rs/src/', import.meta.url).pathname
const WORDS = /\b(room|rooms|stage|stages|planner|verifier|executor|acceptance|evidence|lodge_gate)\b/i
const FILES = /\.(rs|mjs)$/

const walk = dir => readdirSync(dir).flatMap(name => {
  const path = join(dir, name)
  return statSync(path).isDirectory() ? walk(path) : (FILES.test(name) ? [path] : [])
})

const hits = []
for (const file of walk(ROOT)) {
  const lines = readFileSync(file, 'utf8').split('\n')
  lines.forEach((line, index) => {
    if (WORDS.test(line)) hits.push(`${relative(ROOT, file)}:${index + 1}: ${line.trim().slice(0, 120)}`)
  })
}

if (hits.length > 0) {
  console.error('base vocabulary: 基座里出现了上层的词：')
  for (const hit of hits) console.error(`  ${hit}`)
  console.error('基座只认自己的词：bot、group、thread、turn、message、usage、lease、card。')
  process.exit(1)
}
console.log('base vocabulary: ok（基座不认房间、阶段、角色、验收和判定工具）')
