import assert from 'node:assert/strict'
import test from 'node:test'
import { inputGroupsOf, materializeAttachments, mergeInputs } from './inputs.js'

const base = {
  kind: 'image',
  name: '0b1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d.png',
  path: '/Users/me/Library/Application Support/Lodge/base-data-rs/attachments/0b1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d.png',
  mime: 'image/png',
  bytes: 1200,
}

test('materializing attachments replaces the base path with the runtime path', async () => {
  const calls = []
  const result = await materializeAttachments({
    inputId: 'group-1',
    attachments: [base],
    port: {
      materializeInputs: async input => {
        calls.push(input)
        return {
          inputId: 'group-1',
          files: [{
            name: base.name,
            path: `/tmp/inputs/group-1/${base.name}`,
            mime: 'image/png',
            sha256: 'a'.repeat(64),
          }],
        }
      },
    },
  })
  assert.deepEqual(calls, [{ inputId: 'group-1', files: [{ name: base.name, mime: 'image/png' }] }])
  assert.equal(result.error, undefined)
  assert.equal(result.attachments[0].path, `/tmp/inputs/group-1/${base.name}`)
  assert.deepEqual(result.inputs.groups, ['group-1'])
})

test('a missing runtime file is an error, not a stale path', async () => {
  const result = await materializeAttachments({
    inputId: 'group-1',
    attachments: [base],
    port: { materializeInputs: async () => ({ inputId: 'group-1', files: [] }) },
  })
  assert.equal(result.error, '附件没有准备好；稍后再试')
})

test('inputs merge by group and file name', () => {
  const merged = mergeInputs(
    { groups: ['g1'], files: [{ name: 'a.png', path: '/i/g1/a.png' }] },
    { groups: ['g2'], files: [{ name: 'a.png', path: '/i/g1/a.png' }, { name: 'b.png', path: '/i/g2/b.png' }] },
  )
  assert.deepEqual(merged.groups, ['g1', 'g2'])
  assert.equal(merged.files.length, 2)
  assert.deepEqual(inputGroupsOf({ workRound: { inputs: merged } }), ['g1', 'g2'])
})
