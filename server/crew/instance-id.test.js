import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { instanceIdOf } from './instance-id.js'

test('the same data directory keeps the same instance id', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-instance-'))
  try {
    const first = instanceIdOf(dir)
    const second = instanceIdOf(dir)
    assert.equal(first, second)
    assert.match(first, /^lodge-[a-f0-9]{24}$/)
    // realpath 和原路径是同一份实例。
    assert.equal(instanceIdOf(realpathSync(dir)), first)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('another data directory is another instance', () => {
  const a = mkdtempSync(join(tmpdir(), 'lodge-instance-a-'))
  const b = mkdtempSync(join(tmpdir(), 'lodge-instance-b-'))
  try {
    assert.notEqual(instanceIdOf(a), instanceIdOf(b))
  } finally {
    rmSync(a, { recursive: true, force: true })
    rmSync(b, { recursive: true, force: true })
  }
})
