// 把仓库内的 .githooks 接到当前 checkout；npm install 后自动执行，也可手动 npm run setup:hooks。
// 接上的是两道门：提交前跑快速单测；推送前小改动只跑单测，其余按改动裁剪门禁。
import { chmodSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const inside = spawnSync('git', ['rev-parse', '--git-dir'], { cwd: root, encoding: 'utf8' })

if (inside.status !== 0) {
  console.log('setup-hooks: 不在 git checkout 里，跳过')
  process.exit(0)
}

const hooks = ['pre-commit', 'pre-push']
const missing = hooks.filter(name => !existsSync(resolve(root, '.githooks', name)))
if (missing.length > 0) {
  console.error(`setup-hooks: .githooks/${missing.join('、.githooks/')} 不存在`)
  process.exit(1)
}
for (const name of hooks) chmodSync(resolve(root, '.githooks', name), 0o755)

const result = spawnSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: root, stdio: 'inherit' })
if (result.status !== 0) process.exit(result.status ?? 1)
console.log('setup-hooks: 已接到 .githooks/pre-commit 和 .githooks/pre-push')
