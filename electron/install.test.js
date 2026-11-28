import assert from 'node:assert/strict'
import test from 'node:test'
import { applescriptString, installCommandOf, installEntryOf, runInTerminal, terminalScript } from './install.mjs'

test('only catalog ids produce a command; anything else is refused', () => {
  assert.equal(installCommandOf('gemini'), 'npm install -g @google/gemini-cli')
  assert.equal(installCommandOf('aider'), 'python3 -m pip install aider-install && aider-install')
  assert.equal(installCommandOf('cursor-agent'), null, '没有可靠命令的只给文档，不给命令')
  assert.equal(installCommandOf('rm -rf /'), null)
  assert.equal(installCommandOf(''), null)
  assert.equal(installCommandOf(undefined), null)
  assert.equal(installEntryOf('gemini').name, 'Gemini CLI')
})

test('the command is quoted into the applescript, not concatenated', () => {
  assert.equal(applescriptString('npm i -g x'), '"npm i -g x"')
  assert.equal(applescriptString('say "hi"'), '"say \\"hi\\""')
  assert.match(terminalScript('npm i -g x'), /do script "npm i -g x"/)
})

test('running opens the user terminal on macOS and refuses elsewhere', () => {
  const calls = []
  const ok = runInTerminal({ command: 'npm i -g x', platform: 'darwin', exec: (file, args) => calls.push({ file, args }) })
  assert.equal(ok.ok, true)
  assert.equal(calls[0].file, 'osascript')
  assert.match(calls[0].args[1], /Terminal/)

  const other = runInTerminal({ command: 'npm i -g x', platform: 'win32', exec: () => {} })
  assert.equal(other.ok, false)
  assert.match(other.error, /macOS/)
  assert.equal(runInTerminal({ command: '', platform: 'darwin', exec: () => {} }).ok, false)
})
