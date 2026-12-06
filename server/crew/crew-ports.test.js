import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createCrewPorts } from './crew-ports.js'

test('a render capability declared by the base reaches the member environment', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-ports-env-'))
  const binDir = mkdtempSync(join(tmpdir(), 'lodge-ports-bin-'))
  try {
    const bin = join(binDir, 'lodge-render')
    writeFileSync(bin, '#!/bin/sh\necho render\n')
    chmodSync(bin, 0o755)
    const ports = createCrewPorts({ render: async () => ({ svg: true, bin }) })
    const result = await ports.workspace.writeMemberEnv({
      room: { id: 'room-1' },
      memberId: 'worker',
      path: root,
    })
    const dest = join(root, '.lodge', 'bin', 'lodge-render')
    assert.equal(existsSync(dest), true)
    assert.match(readFileSync(result.file, 'utf8'), /LODGE_RENDER_BIN=/)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(binDir, { recursive: true, force: true })
  }
})
