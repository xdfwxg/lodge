// 会记账的最小 stdio MCP 服务器：每次 tools/call 往日志里追加一行工具名。
// 用来验证“没有放行时网关根本没转发”——回复是不是 pong 还不够，得看上游有没有被调用。
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const log = process.env.LODGE_TEST_MCP_LOG ?? ''
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`)

createInterface({ input: process.stdin }).on('line', line => {
  let message = null
  try { message = JSON.parse(line) } catch { return }
  const { id, method, params } = message
  if (method === 'initialize') {
    return send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'log', version: '0.0.1' },
      },
    })
  }
  if (method === 'notifications/initialized') return
  if (method === 'tools/list') {
    return send({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [{
          name: 'ping',
          description: '返回 pong，并记下这次调用。',
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        }],
      },
    })
  }
  if (method === 'tools/call') {
    const name = params?.name ?? ''
    if (log !== '') appendFileSync(log, `${name}\n`)
    return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'pong' }] } })
  }
  if (id !== undefined) send({ jsonrpc: '2.0', id, result: {} })
})
