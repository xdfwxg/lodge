#!/usr/bin/env node
// 注册冒烟用的“陌生 CLI”：只认 --message 一种调用形状，其余调用静默退出。
// 这样测试能证明注册在候选调用形状里按顺序试、并且认出了能用的一种。
const argv = process.argv.slice(2)
if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write('usage: fake-unknown-agent --message <prompt>\n')
  process.exit(0)
}
if (argv.includes('--version')) {
  process.stdout.write('fake-unknown-agent 0.0.1\n')
  process.exit(0)
}
const index = argv.indexOf('--message')
if (index >= 0) {
  const prompt = argv[index + 1] ?? ''
  if (prompt.includes('lodge-ok')) {
    process.stdout.write('lodge-ok\n')
    process.exit(0)
  }
  process.stdout.write(`fake: ${prompt}\n`)
  process.exit(0)
}
// 其他调用形状：没有输出，注册会继续试下一种。
process.exit(0)
