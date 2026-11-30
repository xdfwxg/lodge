// 命令在交给基座真正执行之前，先让 shell 只解析、不执行（`sh -n`）。
// 解析不过的命令永远跑不出真实结果：引号没配平、括号没闭合、here-doc 没结尾，
// 都会在验收时变成“跑不起来”，白退一轮。这里当场说清楚是哪一条、shell 怎么说的。
//
// 只判语法，不判对错：命令跑起来失败是正常的（活还没干完、检查本来就该红）。
import { spawnSync } from 'node:child_process'

const MESSAGE_LIMIT = 400

export const commandSyntaxErrorOf = command => {
  const text = typeof command === 'string' ? command.trim() : ''
  if (text === '') return ''
  const result = spawnSync('sh', ['-n', '-c', text], { encoding: 'utf8', timeout: 2_000 })
  // 平台自己起不来 shell（没有 sh、被沙箱拦下）：这不是命令的问题，交给真正的执行去报。
  if (result.error !== undefined) return ''
  if (result.status === 0) return ''
  const message = String(result.stderr ?? '').trim() || String(result.stdout ?? '').trim()
  return (message === '' ? 'shell 解析不了这条命令' : message).slice(0, MESSAGE_LIMIT)
}

// 一组命令里第一条解析不过的。提交时用它一次说清，不让作者一条条碰。
export const firstSyntaxErrorOf = commands => {
  for (const command of Array.isArray(commands) ? commands : []) {
    const error = commandSyntaxErrorOf(command)
    if (error !== '') return { command: String(command).trim(), error }
  }
  return null
}
