import assert from 'node:assert/strict'
import test from 'node:test'
import { missingSubmittedFilesOf } from './missing-files.js'

test('a file a check needs but the delivery omits is named', () => {
  assert.deepEqual(missingSubmittedFilesOf({
    submitted: ['lodge-proof.json', 'tools/verify-contract.mjs'],
    checks: [{ command: 'node tools/verify-contract.mjs' }],
    files: ['lodge-proof.json'],
  }), ['tools/verify-contract.mjs'])
})

test('a delivered file is not missing, and an unreferenced one is not blamed', () => {
  assert.deepEqual(missingSubmittedFilesOf({
    submitted: ['tools/check.mjs', 'notes.txt'],
    checks: [{ command: 'node tools/check.mjs' }],
    files: ['tools/check.mjs'],
  }), [])
})

test('a check with no file reference produces no claim', () => {
  assert.deepEqual(missingSubmittedFilesOf({
    submitted: ['notes.txt'],
    checks: [{ command: 'npm test' }],
    files: [],
  }), [])
})
