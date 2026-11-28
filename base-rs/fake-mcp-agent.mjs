#!/usr/bin/env node
// 注册冒烟用的“可进工作室”的陌生 CLI：说 claude 的 stream-json 方言，
// 带 --mcp-config 时会“调用”lodge_probe 的 ping（用真实事件帧表达），不带就只回话。
const argv = process.argv.slice(2)
const write = frame => process.stdout.write(`${JSON.stringify(frame)}\n`)
const init = () => write({ type: 'system', subtype: 'init', session_id: 'fake-mcp-session' })
const usage = { input_tokens: 9, output_tokens: 5, cache_read_input_tokens: 0 }
const done = text => {
  write({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
  write({ type: 'result', is_error: false, result: text, usage })
}

if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write('usage: fake-mcp-agent -p --output-format stream-json --mcp-config <file> -- <prompt>\n')
  process.exit(0)
}
if (argv.includes('--version')) {
  process.stdout.write('fake-mcp-agent 0.0.1\n')
  process.exit(0)
}
const config = argv.find(arg => arg.startsWith('--mcp-config='))
if (config !== undefined) {
  init()
  write({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'tool-ping', name: 'mcp__lodge_probe__ping', input: {} }],
    },
  })
  write({
    type: 'user',
    message: {
      role: 'user',
      content: [{
        type: 'tool_result',
        tool_use_id: 'tool-ping',
        is_error: false,
        content: [{ type: 'text', text: JSON.stringify({ pong: true }) }],
      }],
    },
  })
  done('lodge-ok')
  process.exit(0)
}
const index = argv.indexOf('--message')
if (index >= 0) {
  process.stdout.write('lodge-ok\n')
  process.exit(0)
}
init()
done('lodge-ok')
