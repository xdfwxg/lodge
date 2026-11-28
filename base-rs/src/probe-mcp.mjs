// 注册冒烟用的最小 MCP 服务器：只提供一个 ping，用来证明这台引擎能挂 MCP 并真的调用工具。
// 零依赖、stdio；模型调到它，驱动的事件流里就会出现这次工具调用，注册据此判定“交得回”。
import { createInterface } from 'node:readline'

const send = value => process.stdout.write(`${JSON.stringify(value)}\n`)

const tool = {
  name: 'ping',
  description: '健康检查。调用它，然后继续。',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
}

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
        serverInfo: { name: 'lodge-probe', version: '0.0.1' },
      },
    })
  }
  if (method === 'notifications/initialized') return
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: [tool] } })
  if (method === 'tools/call') {
    if (params?.name !== 'ping') {
      return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: '没有这个工具。' }], isError: true } })
    }
    return send({
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: 'pong' }],
        structuredContent: { pong: true },
        isError: false,
      },
    })
  }
  if (id !== undefined) send({ jsonrpc: '2.0', id, result: {} })
})
