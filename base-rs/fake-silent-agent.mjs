#!/usr/bin/env node
// 注册冒烟用的“不回应”程序：任何调用都没有输出，用来验证失败提示。
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write('usage: fake-silent-agent [nothing]\n')
  process.exit(0)
}
process.exit(0)
