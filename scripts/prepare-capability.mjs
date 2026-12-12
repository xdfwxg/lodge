// 打包带上首次启动要用的能力基准：脚本、能力表、假引擎，和仓库里跑的是同一套探针。
// 目标布局与 resources/app/base-rs 对齐：脚本里的 ../server 指向应用自带的 server 副本。
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const source = join(root, 'base-rs')
const dest = join(root, 'build', 'capability')
const files = [
  'sandbox-bench.test.mjs',
  'sandbox-capability.mjs',
  'sandbox-capabilities.json',
  'fake-pi.mjs',
]

rmSync(dest, { recursive: true, force: true })
mkdirSync(dest, { recursive: true })
for (const file of files) {
  const from = join(source, file)
  if (!existsSync(from)) {
    console.error(`缺少 ${file}：${from}`)
    process.exit(1)
  }
  copyFileSync(from, join(dest, file))
}
// 基座按 LODGE_PI_BIN 直接执行这个文件：POSIX 上必须有可执行位。
if (process.platform !== 'win32') chmodSync(join(dest, 'fake-pi.mjs'), 0o755)
console.log(`capability bench bundled: ${dest}`)
