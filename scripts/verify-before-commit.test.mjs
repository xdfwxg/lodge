import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

test('the gate runs in the cwd the hook was triggered from', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-hook-cwd-'))
  try {
    assert.equal(verifyCwdOf({ cwd: dir }), dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a payload without a usable cwd falls back to the hook process', () => {
  assert.equal(verifyCwdOf({}), process.cwd())
  assert.equal(verifyCwdOf(null), process.cwd())
  assert.equal(verifyCwdOf({ cwd: '   ' }), process.cwd())
  assert.equal(verifyCwdOf({ cwd: 42 }), process.cwd())
})

test('a cwd that is not a directory falls back instead of failing the gate', () => {
  assert.equal(verifyCwdOf({ cwd: join(tmpdir(), 'lodge-no-such-dir-xyz') }), process.cwd())
})
