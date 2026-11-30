import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const load = async dataDir => {
  process.env.CREW_DATA_DIR = dataDir
  return import(`./base-cursor.js?data=${encodeURIComponent(dataDir)}`)
}

test('the cursor survives a restart and only rewrites when it moved', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-cursor-'))
  try {
    const cursor = await load(dir)
    assert.equal(cursor.readBaseCursor(), null)
    cursor.rememberBaseCursor('s1:42')
    assert.equal(cursor.flushBaseCursor(), true)
    assert.equal(cursor.readBaseCursor(), 's1:42')
    assert.equal(readFileSync(join(dir, 'base-cursor'), 'utf8'), 's1:42\n')
    // 同一个游标再写一次没有意义。
    cursor.rememberBaseCursor('s1:42')
    assert.equal(cursor.flushBaseCursor(), false)
    writeFileSync(join(dir, 'base-cursor'), 's1:99\n')
    assert.equal(cursor.readBaseCursor(), 's1:99')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
