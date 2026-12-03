import assert from 'node:assert/strict'
import test from 'node:test'
import { assertPinnedSource, isRemoteSource, sourcePinProblem } from './source-pin.js'

const commit = '0123456789abcdef0123456789abcdef01234567'
const sha256 = 'a'.repeat(64)

test('a local path is already pinned by the repo', () => {
  assert.equal(isRemoteSource('skills/role-packs/executor'), false)
  assert.equal(sourcePinProblem({ source: 'skills/role-packs/executor' }), null)
})

test('a remote source without a commit or content hash is rejected', () => {
  assert.equal(sourcePinProblem({ source: 'https://example.com/skill.git' }), '远程来源要 pin 到 40 位 commit（来源后写 #<commit>）或给出内容 sha256')
  assert.throws(() => assertPinnedSource({ source: 'git+https://example.com/skill.git' }), /没有 pin/)
  assert.throws(() => assertPinnedSource({ source: 'npm:@scope/tool@latest' }), /没有 pin/)
})

test('a 40-character commit or a content hash is a pin', () => {
  assert.equal(sourcePinProblem({ source: `https://example.com/skill.git#${commit}` }), null)
  assert.equal(sourcePinProblem({ source: 'npm:@scope/tool@1.2.3', sha256 }), null)
  assert.equal(assertPinnedSource({ source: `git+https://example.com/skill.git#${commit}` }), `git+https://example.com/skill.git#${commit}`)
})

test('a short commit is not a pin', () => {
  assert.throws(
    () => assertPinnedSource({ source: 'https://example.com/skill.git#0123456' }),
    /40 位 commit/,
  )
})
