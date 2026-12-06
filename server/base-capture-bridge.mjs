// 基座截图入口的同步桥：MCP 工具进程不在回合沙箱里，跑一个子进程拿结果。
// 基座 HTTP 路径只在这个适配层出现；server/crew 里的工具只认“截图”这件事。
import { readFileSync } from 'node:fs'

const input = JSON.parse(readFileSync(0, 'utf8'))
const url = new URL('/api/sandbox/capture', input.baseUrl)
const body = JSON.stringify(input.payload ?? {})

fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body,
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
