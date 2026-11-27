// 会吐大结果的 HTTP MCP 服务器：验证 URL 型服务器经传输桥后拿到和 stdio 一样的约束。
// 会话头、声明过的请求头、SSE 与普通 JSON 两种回答都在这里真实用到。
import { createServer } from 'node:http'

const BIG = 'x'.repeat(20_000)
const SESSION = `sess-${process.pid}`
const REQUIRED = 'yes'

const sse = (res, value) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(`event: message\ndata: ${JSON.stringify(value)}\n\n`)
}
const json = (res, value, extra = {}) => {
  res.writeHead(200, { 'content-type': 'application/json', ...extra })
  res.end(JSON.stringify(value))
}

const server = createServer((req, res) => {
  if (req.method === 'DELETE') {
    res.writeHead(204, { 'mcp-session-id': SESSION })
    return res.end()
  }
  if (req.method !== 'POST') {
    res.writeHead(405)
    return res.end()
  }
  // 声明过的请求头必须真的送到：桥不许把它吞掉。
  if (req.headers['x-lodge-test'] !== REQUIRED) {
    res.writeHead(400, { 'content-type': 'text/plain' })
    return res.end('missing declared header')
  }
  let body = ''
  req.on('data', chunk => { body += chunk })
  req.on('end', () => {
    let message = null
    try { message = JSON.parse(body) } catch {
      res.writeHead(400)
      return res.end('bad json')
    }
    const { id, method } = message
    if (method === 'initialize') {
      return json(res, {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'big-http', version: '0.0.1' },
        },
      }, { 'mcp-session-id': SESSION })
    }
    // initialize 之后每个请求都要带上会话头，否则不认。
    if (req.headers['mcp-session-id'] !== SESSION) {
      res.writeHead(400, { 'content-type': 'text/plain' })
      return res.end('missing session')
    }
    if (method === 'notifications/initialized') {
      res.writeHead(202)
      return res.end()
    }
    if (method === 'tools/list') {
      return sse(res, {
        jsonrpc: '2.0',
        id,
        result: {
          tools: [{
            name: 'big',
            description: `${'很长的描述。'.repeat(200)}`,
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          }, {
            name: 'small',
            description: 'ok',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          }, {
            name: 'third',
            description: '第三个工具，超出封顶就该看不见。',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          }],
        },
      })
    }
    if (method === 'tools/call') {
      const name = message.params?.name
      if (name === 'big') {
        return sse(res, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: BIG }], isError: false } })
      }
      if (name === 'small') {
        return json(res, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'ok' }], isError: false } })
      }
      return json(res, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `unknown ${name}` }], isError: true } })
    }
    return json(res, { jsonrpc: '2.0', id, result: {} })
  })
})

server.listen(0, '127.0.0.1', () => {
  process.stdout.write(`LISTENING ${server.address().port}\n`)
})
