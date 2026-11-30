import assert from 'node:assert/strict'
import test from 'node:test'
import { orphanDirsOf } from './gc-worktrees.mjs'

test('only room-shaped directories can be orphans', () => {
  const orphans = orphanDirsOf({
    dirs: ['1a9bf2aa', 'f7495b79', 'room-d91cf9bb', '.DS_Store', 'notes', 'archive', 'room-lodge'],
    roomIds: ['room-1a9bf2aa', 'room-d91cf9bb'],
    root: '/tmp/wt',
  })
  // 只认 8 位十六进制的短号；notes/archive/room-lodge 是别人的目录，绝不删除。
  assert.deepEqual(orphans, ['/tmp/wt/f7495b79'])
})

test('both <short> and room-<short> forms are recognized and claimed', () => {
  assert.deepEqual(orphanDirsOf({ dirs: ['room-deadbeef'], roomIds: [], root: '/tmp/wt' }), ['/tmp/wt/room-deadbeef'])
  assert.deepEqual(orphanDirsOf({ dirs: ['deadbeef'], roomIds: ['room-deadbeef'], root: '/tmp/wt' }), [])
  assert.deepEqual(orphanDirsOf({ dirs: [], roomIds: ['room-deadbeef'], root: '/tmp/wt' }), [])
})
