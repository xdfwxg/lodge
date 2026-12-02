// 受控 git / 截图端点的假基座。必须跑在独立进程里：同步桥会堵住同一进程的事件循环，
// 同进程的 HTTP 服务在桥返回之前没法应答。
import { createServer } from 'node:http'

const server = createServer(async (request, response) => {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const body = chunks.length === 0 ? null : JSON.parse(Buffer.concat(chunks).toString('utf8'))
  const reply = (status, payload) => {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(payload))
  }
  if (request.url === '/api/sandbox/git') {
    if (body?.work === '/etc') {
      reply(403, { error: '工作目录不在声明范围内' })
      return
    }
    reply(200, { code: 0, timedOut: false, killed: null, stdout: 'ok\n', stderr: '', durationMs: 1, echo: body })
    return
  }
  if (request.url === '/api/sandbox/capture') {
    reply(200, body?.file === '/room/blank.html' ? { out: null, reason: '本机没有浏览器' } : { out: body?.out, bytes: 4, echo: body })
    return
  }
  reply(404, { error: '没有这个端点' })
})

server.listen(0, '127.0.0.1', () => {
  process.stdout.write(`${server.address().port}\n`)
})
