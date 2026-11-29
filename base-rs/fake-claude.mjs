#!/usr/bin/env node
// 测试用 claude：说同一套 stream-json 帧，用来确定性地验证驱动映射（不调模型）。
// 模式按提示词关键字分支，也可以用 CLAUDE_FAKE_MODE 直接指定。

import { createInterface } from 'node:readline'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const argv = process.argv.slice(2)
if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write('usage: claude -p --output-format stream-json --verbose --tools <tools> --permission-mode <mode> --append-system-prompt <text> --mcp-config <json> --strict-mcp-config --allowedTools <tools> [--model <model>] [prompt]\n')
  process.exit(0)
}
if (argv.includes('--version') || argv.includes('-v')) {
  process.stdout.write('claude 0.0.0-fake\n')
  process.exit(0)
}

const write = frame => process.stdout.write(`${JSON.stringify(frame)}\n`)
const mode = process.env.CLAUDE_FAKE_MODE ?? ''
const argValue = name => {
  const index = argv.indexOf(name)
  return index >= 0 ? argv[index + 1] : undefined
}
const prompt = argv[argv.length - 1] ?? ''
// 真 CLI 把会话写在配置目录里；假 CLI 也写一份，驱动才找得到、下一回合才敢续。
// 同时在同一个目录留一行调用记录：测试据此断言续跑旗标和补发的上下文。
const configDir = process.env.CLAUDE_CONFIG_DIR
if (typeof configDir === 'string' && configDir !== '') {
  try {
    const project = join(configDir, 'projects', 'fake-project')
    mkdirSync(project, { recursive: true })
    writeFileSync(join(project, 'fake-claude-session.jsonl'), '{}\n')
    appendFileSync(join(configDir, 'invocations.log'), `${JSON.stringify({ argv, prompt })}\n`)
  } catch {}
}
// 驱动会在前面加房间上下文；这一轮真正的内容在【这一轮】之后。
const body = prompt.includes('【这一轮】') ? prompt.split('【这一轮】').pop().trim() : prompt

const init = () => write({
  type: 'system',
  subtype: 'init',
  session_id: 'fake-claude-session',
  tools: [],
  mcp_servers: [],
  model: argValue('--model') ?? 'cli-default',
})
const usage = { input_tokens: 11, output_tokens: 7, cache_read_input_tokens: 5 }
const result = (extra = {}) => write({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: '',
  session_id: 'fake-claude-session',
  usage,
  ...extra,
})
const reply = text => {
  init()
  write({
    type: 'assistant',
    session_id: 'fake-claude-session',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '这段中间推理不该进房间' },
        { type: 'text', text: text.slice(0, 7) },
        { type: 'text', text: text.slice(7) },
      ],
    },
  })
  result({ result: text })
}

if (mode === 'tool-slow' || body.includes('慢工具')) {
  // 工具在跑、期间没有输出：驱动要按“工具”计时，不能当成模型卡住。
  init()
  write({
    type: 'assistant',
    session_id: 'fake-claude-session',
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'tool-slow-1', name: 'Bash', input: { command: 'sleep 2' } }],
    },
  })
  setTimeout(() => {
    write({
      type: 'user',
      session_id: 'fake-claude-session',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tool-slow-1', is_error: false, content: [{ type: 'text', text: 'ok' }] }],
      },
    })
    result({ result: '工具回来了' })
  }, 2500)
} else if (mode === 'slow' || body.includes('慢') || body.includes('被杀')) {
  // 预算或外部 SIGKILL 收口；不给 result，句柄由驱动/看门人收掉。
  init()
  setInterval(() => {}, 1000)
} else if (mode === 'error' || body.includes('错误结果')) {
  init()
  write({
    type: 'assistant',
    session_id: 'fake-claude-session',
    message: { role: 'assistant', content: [{ type: 'text', text: '半句' }] },
  })
  write({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    result: 'fake claude: model request failed',
    session_id: 'fake-claude-session',
    usage,
  })
} else if (mode === 'no-result' || body.includes('无终态')) {
  init()
  write({
    type: 'assistant',
    session_id: 'fake-claude-session',
    message: { role: 'assistant', content: [{ type: 'text', text: '半句' }] },
  })
  process.stderr.write('fake claude: connection reset before result\n')
  // 让驱动的 stderr 读取任务先拿到尾巴，再退出。
  setTimeout(() => process.exit(1), 120)
} else if (mode === 'tools' || body.includes('交回方案')) {
  // 工具往返：模型调用 gate，结果里带回提交号；驱动要把它记成活动与回执。
  init()
  write({
    type: 'assistant',
    session_id: 'fake-claude-session',
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: '先交方案。' },
        { type: 'tool_use', id: 'tool-1', name: 'mcp__lodge_gate__submit_plan', input: { stages: [{ title: '一步' }] } },
      ],
    },
  })
  write({
    type: 'user',
    session_id: 'fake-claude-session',
    message: {
      role: 'user',
      content: [{
        type: 'tool_result',
        tool_use_id: 'tool-1',
        is_error: false,
        content: [{ type: 'text', text: JSON.stringify({ submissionId: 'sub-1' }) }],
      }],
    },
  })
  write({
    type: 'assistant',
    session_id: 'fake-claude-session',
    message: { role: 'assistant', content: [{ type: 'text', text: '已交回。' }] },
  })
  result({ result: '已交回。' })
} else if (body.includes('系统')) {
  reply(`system:${argValue('--append-system-prompt') ?? ''}`)
} else if (body.includes('参数')) {
  const modelIndex = argv.indexOf('--model')
  const toolsArg = argv.indexOf('--tools') >= 0
    ? argv[argv.indexOf('--tools') + 1]
    : (argv.find(arg => arg.startsWith('--tools=')) ?? null)
  reply(`args:${JSON.stringify({
    model: modelIndex >= 0 ? argv[modelIndex + 1] : null,
    tools: toolsArg,
    verbose: argv.includes('--verbose'),
    output: argValue('--output-format') ?? null,
    mcp: argv.find(arg => arg.startsWith('--mcp-config')) ?? null,
    strictMcp: argv.includes('--strict-mcp-config'),
    allowed: argv.find(arg => arg.startsWith('--allowedTools')) ?? null,
    permission: argValue('--permission-mode') ?? null,
  })}`)
} else if (body.includes('上下文')) {
  reply(`context:${prompt}`)
} else {
  reply(`claude: ${body}`)
}

// stdin 不参与 v1：-p 是一次性调用。保留 readline 只为防父进程还开着管道。
createInterface({ input: process.stdin }).on('line', () => {})
