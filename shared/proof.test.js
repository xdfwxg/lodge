import assert from 'node:assert/strict'
import test from 'node:test'
import { PROOF_ENTRY_LIMIT, normalizeProof, proofSpecOf } from './proof.js'

test('a proof is one entry plus optional steps that name the outcomes they prove', () => {
  // 每条 step 可以声明它证明哪条契约要求；平台据此把结果映射到验收。
  const proof = normalizeProof({
    entry: 'npm test',
    steps: [
      'npm run lint',
      { run: 'node check-size.mjs', outcomes: ['size-300', ' size-300 ', ''] },
      { run: '' },
      42,
    ],
  })
  assert.equal(proof.entry, 'npm test')
  assert.deepEqual(proof.steps, [
    { run: 'npm run lint', outcomes: [] },
    { run: 'node check-size.mjs', outcomes: ['size-300'] },
  ])
})

test('the published proof example is a proof the platform accepts', () => {
  // gate-context 直接给执行官看这份例子；例子本身必须能过同一个校验器。
  const spec = proofSpecOf('lodge-proof/1.json')
  assert.equal(spec.file, 'lodge-proof/1.json')
  const normalized = normalizeProof({ entry: spec.entry, steps: spec.steps })
  assert.equal(normalized.entry, spec.entry)
  assert.deepEqual(normalized.steps, spec.steps)
})

test('a proof without an entry is not a proof', () => {
  assert.equal(normalizeProof({ steps: [{ run: 'npm test' }] }), null)
  assert.equal(normalizeProof(null), null)
  assert.equal(normalizeProof({ entry: '  ' }), null)
})

test('a long command is kept whole or refused, never cut into a broken one', () => {
  const long = `node -e '${'x'.repeat(900)}'`
  assert.equal(normalizeProof({ entry: long }).entry, long)
  const tooLong = `node -e '${'x'.repeat(PROOF_ENTRY_LIMIT)}'`
  assert.equal(normalizeProof({ entry: tooLong }), null)
  assert.deepEqual(normalizeProof({ entry: 'npm test', steps: [{ run: tooLong }] }).steps, [])
})
