#!/usr/bin/env node
// 注册冒烟用的“陌生 CLI”：只有宿主进程的变量没被带进来时才回应。
// 它锁住一条边界——注册看到的必须是真实回合会看到的环境，而不是登录这个终端的人的环境。
const argv = process.argv.slice(2)
if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write('usage: fake-env-agent --message <prompt>\n')
  process.exit(0)
}
if (argv.includes('--version')) {
  process.stdout.write('fake-env-agent 0.0.1\n')
  process.exit(0)
}
const index = argv.indexOf('--message')
if (index < 0) process.exit(0)
// 看见了宿主的变量（或连 HOME 都没有）：装作叫不动，让注册如实失败。
if (process.env.LODGE_SMOKE_LEAK !== undefined || process.env.ANTHROPIC_API_KEY !== undefined) process.exit(0)
if (process.env.HOME === undefined) process.exit(0)
process.stdout.write('lodge-ok\n')
