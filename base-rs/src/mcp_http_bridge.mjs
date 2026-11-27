// 传输桥：把 stdio 上的 MCP 消息原样转给一个 HTTP(S) MCP 端点，再把回答转回来。
// 它只搬字，不做策略：裁剪、落盘、工具面封顶都在基座网关（`--mcp-gate`）里。
// 这样 URL 型和 stdio 型服务器走同一套规则，平台不因为传输方式不同开第二扇门。
// 环境：LODGE_MCP_URL 是端点；LODGE_MCP_HEADERS 是声明过的请求头（JSON 对象，可省）。
import { createInterface } from 'node:readline'

const URL_TEXT = process.env.LODGE_MCP_URL ?? ''
const HEADERS_ENV = process.env.LODGE_MCP_HEADERS ?? ''
const TIMEOUT_MS = 120_000

const send = value => process.stdout.write(`${JSON.stringify(value)}\n`)

const declaredHeaders = () => {
  if (HEADERS_ENV.trim() === '') return {}
  try {
    const parsed = JSON.parse(HEADERS_ENV)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && key.trim() !== '') out[key] = value
    }
    return out
  } catch {
    return {}
  }
}

const DECLARED = declaredHeaders()
let sessionId = ''
let protocolVersion = ''

// 一条 SSE 消息可以由多行 data 组成；空行才是消息结束。服务器也可能在流里夹通知。
const parseSse = (text, onMessage) => {
  let data = []
  for (const line of text.split(/\r?\n/)) {
    if (line === '') {
      if (data.length > 0) {
        onMessage(data.join('\n'))
        data = []
      }
      continue
    }
    if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
  }
  if (data.length > 0) onMessage(data.join('\n'))
}

const failure = (id, message) => {
  if (id === undefined) return
  send({ jsonrpc: '2.0', id, error: { code: -32000, message } })
}

const forward = async message => {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...DECLARED,
  }
  if (sessionId !== '') headers['mcp-session-id'] = sessionId
  if (protocolVersion !== '') headers['mcp-protocol-version'] = protocolVersion

  let response = null
  try {
    response = await fetch(URL_TEXT, {
      method: 'POST',
      headers,
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (error) {
    // 通知没有回执；请求要如实回一句，不然回合只能等到超时。
    failure(message.id, `HTTP MCP 端点连不上：${error?.message ?? error}`)
    return
  }

  const captured = response.headers.get('mcp-session-id')
  if (captured !== null && captured !== '') sessionId = captured

  if (message.id === undefined) return

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    const reason = detail.trim() === '' ? '' : `：${detail.trim().slice(0, 400)}`
    failure(message.id, `HTTP MCP 端点返回 ${response.status}${reason}`)
    return
  }

  const type = (response.headers.get('content-type') ?? '').toLowerCase()
  const text = await response.text().catch(() => '')
  if (text.trim() === '') {
    failure(message.id, 'HTTP MCP 端点没有给出回答。')
    return
  }
  if (type.includes('text/event-stream')) {
    let answered = false
    parseSse(text, data => {
      try {
        const parsed = JSON.parse(data)
        answered = true
        send(parsed)
      } catch {}
    })
    if (!answered) failure(message.id, 'HTTP MCP 端点的事件流里没有可读的回答。')
    return
  }
  try {
    send(JSON.parse(text))
  } catch {
    failure(message.id, 'HTTP MCP 端点回的不是 JSON-RPC。')
  }
}

// 消息一条一条来：顺序稳定，服务器不必猜是谁先到。
let chain = Promise.resolve()

createInterface({ input: process.stdin }).on('line', line => {
  const text = line.trim()
  if (text === '') return
  let message = null
  try {
    message = JSON.parse(text)
  } catch {
    return
  }
  if (message === null || typeof message !== 'object') return
  if (message.method === 'initialize') {
    const declared = message.params?.protocolVersion
    if (typeof declared === 'string') protocolVersion = declared
  }
  chain = chain.then(() => forward(message)).catch(error => {
    // 一条坏消息不能把桥弄死，也不能让请求没有回执。
    failure(message.id, `转发失败：${error?.message ?? error}`)
  })
})

// 会话结束：按 MCP 的规矩尽力撤掉远端会话，撤不掉也不影响本机退出。
process.stdin.on('end', () => {
  chain.finally(() => {
    if (sessionId !== '') {
      const headers = { 'mcp-session-id': sessionId, ...DECLARED }
      fetch(URL_TEXT, { method: 'DELETE', headers, signal: AbortSignal.timeout(2_000) }).catch(() => {})
    }
  })
})
