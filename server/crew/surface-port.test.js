import assert from 'node:assert/strict'
import test from 'node:test'
import { assertSurfacePort } from './surface-port.js'

test('a body only needs send, cancel and hold', () => {
  assert.doesNotThrow(() => assertSurfacePort({
    kind: 'minimal',
    send: async () => {},
    cancel: async () => {},
    hold: async () => {},
  }))
})

test('a body without send is refused', () => {
  assert.throws(
    () => assertSurfacePort({ kind: 'minimal', cancel: async () => {}, hold: async () => {} }),
    /缺少方法：send/,
  )
})
