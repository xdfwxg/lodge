// 开发时的启动器：生成一个动作令牌，同一次交给 Lodge 服务和 Vite 代理。
// 写操作因此在开发态也走“令牌只在服务端和代理手里”的边界，和桌面版一致。
import { randomUUID } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const token = randomUUID()
// 评测和脚本要用同一个令牌；写出来，省得去翻进程环境。
console.log(`[dev] LODGE_ACTION_TOKEN=${token}`)

// 沙箱能力报告是工作室提交方案的前置事实。打包版首次启动会跑基准；dev 没有那层启动器，
// 清过 .data 后如果缺报告，工作室会永远停在“保护还没检查过”。首次 dev 启动补跑一次。
// 这不是单测：它只写 .data/sandbox-capability.json，基座每次 health 都会重新读这份文件。
const capabilityFile = resolve('.data', 'sandbox-capability.json')
if (!existsSync(capabilityFile)) {
  console.log('[dev] 沙箱能力报告不存在，先跑一次 npm run sandbox:capabilities')
  const bench = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'sandbox:capabilities'], {
    stdio: 'inherit',
    env: { ...process.env, LODGE_CAPABILITY_OUT: capabilityFile },
  })
  if (bench.status !== 0 || !existsSync(capabilityFile)) {
    console.warn('[dev] 沙箱能力报告没有生成；工作室会停在“保护还没检查过”，修好基座后再跑一次 npm run sandbox:capabilities')
  }
}

const child = spawn('npx', ['concurrently', '-k', '-n', 'server,ui', '-c', 'blue,green', 'node server/index.js', 'vite'], {
  stdio: 'inherit',
  env: { ...process.env, LODGE_ACTION_TOKEN: token },
})
const stop = signal => child.kill(signal)
process.on('SIGINT', () => stop('SIGINT'))
process.on('SIGTERM', () => stop('SIGTERM'))
child.on('exit', code => process.exit(code ?? 0))
