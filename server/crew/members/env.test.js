import assert from 'node:assert/strict'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { memberEnvFile, writeMemberEnv } from './env.js'

test('a member gets its own env file, data directory and port', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-member-env-'))
  try {
    const result = await writeMemberEnv({
      room: { id: 'room-1' },
      memberId: 'verifier-2',
      path: root,
      port: 4321,
      baseUrl: 'http://127.0.0.1:8799',
    })
    assert.equal(result.file, join(root, '.lodge', 'env'))
    assert.equal(memberEnvFile(root), result.file)
    assert.equal(existsSync(join(root, '.lodge', 'member-data')), true)
    assert.equal(existsSync(join(root, '.lodge', 'tmp')), true)
    const text = readFileSync(result.file, 'utf8')
    assert.match(text, /LODGE_ROOM_ID=room-1/)
    assert.match(text, /LODGE_MEMBER_ID=verifier-2/)
    assert.match(text, /PORT=4321/)
    assert.match(text, /LODGE_MEMBER_DATA_DIR=\.lodge\/member-data/)
    assert.match(text, /LODGE_BASE_URL=http:\/\/127\.0\.0\.1:8799/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a declared render binary lands inside the member workspace', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-member-env-'))
  const binDir = mkdtempSync(join(tmpdir(), 'lodge-render-bin-'))
  try {
    const source = join(binDir, 'lodge-render')
    writeFileSync(source, '#!/bin/sh\necho render\n')
    chmodSync(source, 0o755)
    const result = await writeMemberEnv({
      room: { id: 'room-1' },
      memberId: 'worker',
      path: root,
      render: { svg: true, bin: source },
    })
    const dest = join(root, '.lodge', 'bin', 'lodge-render')
    assert.equal(existsSync(dest), true)
    assert.notEqual(statSync(dest).mode & 0o111, 0)
    assert.match(readFileSync(result.file, 'utf8'), new RegExp(`LODGE_RENDER_BIN=${dest.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
    // 不是可声明的事实就不写这一行：成员不会拿到一个假命令。
    const plain = await writeMemberEnv({ room: { id: 'room-1' }, memberId: 'worker', path: root })
    assert.doesNotMatch(readFileSync(plain.file, 'utf8'), /LODGE_RENDER_BIN/)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(binDir, { recursive: true, force: true })
  }
})

test('the env file and render binary do not write through member symlinks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-member-env-link-'))
  const outside = mkdtempSync(join(tmpdir(), 'lodge-member-env-outside-'))
  const binDir = mkdtempSync(join(tmpdir(), 'lodge-render-src-'))
  try {
    const secret = join(outside, 'secret.txt')
    writeFileSync(secret, 'ORIGINAL\n')
    mkdirSync(join(root, '.lodge', 'bin'), { recursive: true })
    symlinkSync(secret, join(root, '.lodge', 'env'))
    symlinkSync(secret, join(root, '.lodge', 'bin', 'lodge-render'))
    const source = join(binDir, 'lodge-render')
    writeFileSync(source, '#!/bin/sh\necho render\n')
    chmodSync(source, 0o755)

    const result = await writeMemberEnv({
      room: { id: 'room-1' },
      memberId: 'worker',
      path: root,
      render: { svg: true, bin: source },
    })
    // 链接被换成普通文件，工作区外的目标一个字节都没动。
    assert.equal(readFileSync(secret, 'utf8'), 'ORIGINAL\n')
    assert.equal(lstatSync(result.file).isSymbolicLink(), false)
    assert.match(readFileSync(result.file, 'utf8'), /LODGE_ROOM_ID=room-1/)
    const dest = join(root, '.lodge', 'bin', 'lodge-render')
    assert.equal(lstatSync(dest).isSymbolicLink(), false)
    assert.match(readFileSync(dest, 'utf8'), /echo render/)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
    rmSync(binDir, { recursive: true, force: true })
  }
})
