import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { isVcsWrite, verifyCwdOf } from './verify-before-commit.mjs'

test('commit and push are gated, other shell commands are not', () => {
  assert.equal(isVcsWrite('git commit -m "save"'), true)
  assert.equal(isVcsWrite('cd repo && git commit -m "save"'), true)
  assert.equal(isVcsWrite('git -C /tmp/repo push'), true)
  assert.equal(isVcsWrite('git -c user.name=x commit'), true)
  assert.equal(isVcsWrite('git status'), false)
  assert.equal(isVcsWrite('echo "git commit"'), false)
  assert.equal(isVcsWrite('npm test'), false)
})

test('the gate runs in the tree being committed, not wherever the hook cd-ed to', () => {
  // 在 worktree 里提交时，hook 的设置先 cd 到项目根；payload.cwd 才是被提交的树。
  assert.equal(verifyCwdOf({ cwd: tmpdir() }), tmpdir())
  // 拿不到、不是字符串、指向不存在的目录，都回落到当前目录，而不是抛错放行。
  assert.equal(verifyCwdOf({}), process.cwd())
  assert.equal(verifyCwdOf({ cwd: '' }), process.cwd())
  assert.equal(verifyCwdOf({ cwd: 42 }), process.cwd())
  assert.equal(verifyCwdOf({ cwd: '/nonexistent/lodge-worktree' }), process.cwd())
  assert.equal(verifyCwdOf(null), process.cwd())
})
