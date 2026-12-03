import assert from 'node:assert/strict'
import test from 'node:test'
import { PROOF_ENTRY_LIMIT, normalizeProof, proofSpecOf, proofSupported } from './proof.js'

test('a command proof is one entry plus optional steps that name the outcomes they prove', () => {
  // 每条 step 可以声明它证明哪条契约要求；平台据此把结果映射到验收。
  const proof = normalizeProof({
    kind: 'command',
    entry: 'npm test',
    steps: [
      'npm run lint',
      { run: 'node check-size.mjs', outcomes: ['size-300', ' size-300 ', ''] },
      { run: '' },
      42,
    ],
  })
  assert.equal(proof.kind, 'command')
  assert.equal(proof.entry, 'npm test')
  assert.deepEqual(proof.steps, [
    { run: 'npm run lint', outcomes: [] },
    { run: 'node check-size.mjs', outcomes: ['size-300'] },
  ])
})

test('the published proof example is a proof the platform accepts', () => {
  const spec = proofSpecOf()
  const normalized = normalizeProof(spec)
  assert.equal(normalized.entry, spec.entry)
  assert.deepEqual(normalized.steps, spec.steps)
  assert.equal(proofSupported(normalized), true)
})

test('a proof without a kind or command entry is not a proof', () => {
  assert.equal(normalizeProof({ entry: 'npm test' }), null)
  assert.equal(normalizeProof({ kind: 'command', steps: [{ run: 'npm test' }] }), null)
  assert.equal(normalizeProof(null), null)
  assert.equal(normalizeProof({ kind: 'command', entry: '  ' }), null)
})

test('a non-command proof is kept as unsupported evidence', () => {
  const proof = normalizeProof({ kind: 'visual', summary: '截图在附件里' })
  assert.equal(proof.kind, 'visual')
  assert.equal(proof.summary, '截图在附件里')
  assert.equal(proofSupported(proof), false)
})

test('a long command is kept whole or refused, never cut into a broken one', () => {
  const long = `node -e '${'x'.repeat(900)}'`
  assert.equal(normalizeProof({ kind: 'command', entry: long }).entry, long)
  const tooLong = `node -e '${'x'.repeat(PROOF_ENTRY_LIMIT)}'`
  assert.equal(normalizeProof({ kind: 'command', entry: tooLong }), null)
  assert.deepEqual(normalizeProof({ kind: 'command', entry: 'npm test', steps: [{ run: tooLong }] }).steps, [])
})
