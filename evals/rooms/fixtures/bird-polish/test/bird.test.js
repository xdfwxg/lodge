import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import test from 'node:test'

test('a redrawn bird is delivered', () => {
  const svg = 'assets/bird-fixed.svg'
  const png = 'assets/bird-fixed.png'
  const file = existsSync(svg) ? svg : png
  assert.equal(existsSync(file), true, '交付 assets/bird-fixed.svg（或 .png）')
  assert.ok(statSync(file).size > 500, '交付文件不能是空壳')
})
