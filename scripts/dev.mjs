// 开发时的启动器：生成一个动作令牌，同一次交给 Lodge 服务和 Vite 代理。
// 写操作因此在开发态也走“令牌只在服务端和代理手里”的边界，和桌面版一致。
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'

const token = randomUUID()
// 评测和脚本要用同一个令牌；写出来，省得去翻进程环境。
console.log(`[dev] LODGE_ACTION_TOKEN=${token}`)
const child = spawn('npx', ['concurrently', '-k', '-n', 'server,ui', '-c', 'blue,green', 'node server/index.js', 'vite'], {
  stdio: 'inherit',
  env: { ...process.env, LODGE_ACTION_TOKEN: token },
})
const stop = signal => child.kill(signal)
process.on('SIGINT', () => stop('SIGINT'))
process.on('SIGTERM', () => stop('SIGTERM'))
child.on('exit', code => process.exit(code ?? 0))
