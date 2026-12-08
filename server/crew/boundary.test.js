import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const dir = fileURLToPath(new URL('.', import.meta.url))
const walk = folder => readdirSync(folder).flatMap(name => {
  const path = join(folder, name)
  return statSync(path).isDirectory() ? walk(path) : [path]
})
// 递归扫描：房间策略进了 rooms/ 子目录，也不能绕过基座词汇检查。
const sourceFiles = walk(dir)
  .filter(path => path.endsWith('.js') && !path.endsWith('.test.js'))
  .map(path => relative(dir, path))

const forbidden = [
  ['a base-client import', /from ['"](?:\.\.\/)+base\.js['"]/],
  ['an engine import', /from ['"](?:\.\.\/)+engine\.js['"]/],
  ['HTTP transport', /from ['"]node:http['"]/],
  ['the base client type', /createBaseClient/],
  ['the upstream name', /openmausbot/i],
  ['defaultResponder', /defaultResponder/],
  ['memberIds', /memberIds/],
  ['botId / botName', /\bbotId\b|\bbotName\b/],
  ['a bare bot/group variable', /\bbot\b|\bgroup\b/],
  ['a groupId field', /\bgroupId\b/],
  ['approvalMode', /approvalMode/],
  ['mcpServers', /mcpServers/],
  ['threadId', /threadId/],
]

test('crew stays on the semantic side of the engine port', () => {
  for (const file of sourceFiles) {
    // verdict.mode: 'bot' 是评审模式枚举，不是基座的 Bot 对象。
    const text = readFileSync(join(dir, file), 'utf8').replace(/mode:\s*'bot'/g, '')
    for (const [label, pattern] of forbidden) {
      assert.doesNotMatch(text, pattern, `${file} leaks ${label}`)
    }
  }
})

test('git stays inside the workspace provider', () => {
  // paths.js 只用 git 探测默认项目根；交付操作全部在 workspace/git.js。
  const allowed = new Set(['paths.js', 'workspace/git.js'])
  const pattern = /execFileSync\(['"]git['"]|execFile\(['"]git['"]|spawn\(['"]git['"]/
  for (const file of sourceFiles) {
    if (allowed.has(file)) continue
    assert.doesNotMatch(readFileSync(join(dir, file), 'utf8'), pattern, `${file} calls git directly`)
  }
})

test('shell execution stays in the base or the in-sandbox gate', () => {
  // 判定工具进程本来就在这一回合的沙箱里，它起的命令和成员用 bash 同一边界；
  // 其它产品代码只把命令交给基座，不在自己的进程里起 shell。
  const allowed = new Set(['gate/mcp-server.js'])
  const pattern = /\b(?:spawnSync|execFileSync|execSync)\(\s*['"](?:sh|bash|zsh)['"]/
  for (const file of sourceFiles) {
    if (allowed.has(file)) continue
    assert.doesNotMatch(readFileSync(join(dir, file), 'utf8'), pattern, `${file} starts a shell outside the base`)
  }
})
