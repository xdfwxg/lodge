// 一个 Lodge 实例的身份只由数据目录决定：同一目录重启、清空 `.data` 后都不变；
// 换目录或换机器就是另一份实例，基座里旧实例的资源不会被它删。
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'

export const instanceIdOf = dataDir => {
  let canonical = resolve(String(dataDir ?? ''))
  try {
    canonical = realpathSync(canonical)
  } catch {}
  return `lodge-${createHash('sha256').update(canonical).digest('hex').slice(0, 24)}`
}
