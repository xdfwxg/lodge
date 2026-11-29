#!/usr/bin/env node
// 测试用 ACP agent：说同一套 JSON-RPC，用来确定性地验证握手、正文、工具调用和权限请求。
const argv = process.argv.slice(2)
if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write('usage: fake-acp-agent --experimental-acp   (ACP over stdio)\n')
  process.exit(0)
}
if (argv.includes('--version')) {
  process.stdout.write('fake-acp-agent 0.0.1\n')
  process.exit(0)
}
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`)
let sessionId = 'acp-session'

const readline = await import('node:readline')
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', line => {
  let message = null
  try { message = JSON.parse(line) } catch { return }
  const { id, method, params } = message

  // 客户端发来的 session/cancel：直接结束进程。
  if (method === 'session/cancel') {
    process.exit(0)
  }
  if (method === 'initialize') {
    return send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: {} } })
  }
  if (method === 'session/new') {
    sessionId = params?.cwd ? `acp-session@${params.cwd.length}` : 'acp-session'
    return send({ jsonrpc: '2.0', id, result: { sessionId } })
  }
  if (method === 'session/prompt') {
    const text = (params?.prompt ?? []).map(part => part.text ?? '').join('')
    if (text.includes('慢')) {
      // 静默回合：什么都不回，让驱动自己按预算收口。
      return
    }
    if (text.includes('审批')) {
      // 先请求人点头，等客户端回答再继续。
      send({
        jsonrpc: '2.0',
        id: 'perm-1',
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: { toolCallId: 't-perm', title: 'bash', kind: 'execute' },
          options: [
            { optionId: 'allow', name: '允许', kind: 'allow_once' },
            { optionId: 'deny', name: '拒绝', kind: 'reject_once' },
          ],
        },
      })
      pending = () => finish(id)
      return
    }
    return finish(id)
  }
  // 权限请求的回答：记下来，继续这一回合。
  if (message?.result?.outcome !== undefined) {
    lastPermission = message.result.outcome
    const run = pending
    pending = null
    if (typeof run === 'function') run()
  }
})

let pending = null
let lastPermission = null

const finish = promptId => {
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'lodge-ok' } },
    },
  })
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 't-1',
        title: 'files__ping',
        kind: 'other',
        status: 'pending',
        rawInput: { path: '.' },
      },
    },
  })
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 't-1',
        status: 'completed',
        rawOutput: { submissionId: 'sub-acp-1', note: lastPermission === null ? 'no-permission' : lastPermission },
      },
    },
  })
  send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } })
}

process.stdout.write('') // 保持 stdout 打开
