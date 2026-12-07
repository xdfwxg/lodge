// 基座受限执行的同步桥：MCP 工具进程不在回合沙箱里，跑一个子进程把命令交给基座。
// 命令、根和超时的限制都在基座；这里只做一次 HTTP。
import { readFileSync } from 'node:fs'

const input = JSON.parse(readFileSync(0, 'utf8'))
fetch(new URL('/api/sandbox/run', input.baseUrl), {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(input.payload ?? {}),
})
  .then(async response => {
    const text = await response.text()
    process.stdout.write(JSON.stringify({ status: response.status, body: text }))
    process.exit(0)
  })
  .catch(error => {
    process.stdout.write(JSON.stringify({ status: 0, error: String(error?.message ?? error) }))
    process.exit(1)
  })
