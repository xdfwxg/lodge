import assert from 'node:assert/strict'
import test from 'node:test'
import { commandSyntaxErrorOf, firstSyntaxErrorOf } from './command-syntax.js'

test('配平的命令没有语法错误', () => {
  assert.equal(commandSyntaxErrorOf('grep -c "hello" hello.txt'), '')
  assert.equal(commandSyntaxErrorOf('test -f hello.txt && echo ok'), '')
  assert.equal(commandSyntaxErrorOf('printf "%s\\n" a b | wc -l'), '')
  assert.equal(commandSyntaxErrorOf('echo hello | grep -q hello || echo failed'), '')
  assert.equal(commandSyntaxErrorOf(''), '')
  assert.equal(commandSyntaxErrorOf(null), '')
})

test('引号没配平当场报出来，并带上 shell 的原话', () => {
  const error = commandSyntaxErrorOf('grep -c "hello hello.txt')
  assert.notEqual(error, '')
  assert.match(error, /syntax error|unexpected|unterminated/i)
})

test('括号、命令替换或 if 没闭合也算写错', () => {
  assert.notEqual(commandSyntaxErrorOf('for f in a b; do echo $f'), '')
  assert.notEqual(commandSyntaxErrorOf('echo $(foo'), '')
  assert.notEqual(commandSyntaxErrorOf('if true; then echo hi'), '')
})

test('语法对的命令即便运行会失败也不拦', () => {
  // 命令不存在、文件不存在都是运行时的事，交给真正的执行去报，不在解析阶段误杀。
  assert.equal(commandSyntaxErrorOf('definitely-not-a-command --flag'), '')
  assert.equal(commandSyntaxErrorOf('node -n -e 1'), '')
})

test('一组命令里只报第一条写错的', () => {
  assert.equal(firstSyntaxErrorOf(['echo ok', 'test -f hello.txt']), null)
  const broken = firstSyntaxErrorOf(['echo "ok', 'echo ('])
  assert.equal(broken.command, 'echo "ok')
  assert.notEqual(broken.error, '')
  assert.equal(firstSyntaxErrorOf([]), null)
  assert.equal(firstSyntaxErrorOf(undefined), null)
})
