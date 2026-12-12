import assert from 'node:assert/strict'
import test from 'node:test'
import { bareImportsOf } from './prepare-server-deps.mjs'

test('server dependencies are the static bare imports, scoped names intact', () => {
  const source = `
import { readFileSync } from 'node:fs'
import local from './local.js'
import { up } from '../up.js'
export { thing } from 'pkg-x/sub'
import 'side-effect-pkg'
import * as agent from '@scope/agent/dist/entry.js'
`
  assert.deepEqual(bareImportsOf(source), ['@scope/agent', 'pkg-x', 'side-effect-pkg'])
})

test('an empty or relative-only file asks for nothing', () => {
  assert.deepEqual(bareImportsOf(''), [])
  assert.deepEqual(bareImportsOf("import a from './a.js'\nimport b from 'node:path'"), [])
})
