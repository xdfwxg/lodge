import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import * as direct from './direct.js'

const { prepareRoom } = direct
const requireDirect = () => direct

test('direct-mode verifier snapshots never receive env secrets', () => {
  const source = mkdtempSync(join(tmpdir(), 'lodge-direct-src-'))
  const copies = mkdtempSync(join(tmpdir(), 'lodge-direct-copies-'))
  const previous = process.env.CREW_COPY_ROOT
  process.env.CREW_COPY_ROOT = copies
  try {
    writeFileSync(join(source, 'README.md'), '# demo\n')
    writeFileSync(join(source, '.env'), 'TOKEN=local\n')
    const workspaces = prepareRoom({
      source,
      short: 'direct-env',
      members: [
        { id: 'planner', role: 'lead' },
        { id: 'worker', role: 'worker' },
        { id: 'verifier', role: 'verifier' },
      ],
    })
    assert.equal(workspaces.members.worker.path, source)
    assert.notEqual(workspaces.members.planner.path, source)
    assert.notEqual(workspaces.members.verifier.path, source)
    assert.equal(existsSync(join(workspaces.members.worker.path, '.env')), true)
    assert.equal(existsSync(join(workspaces.members.planner.path, '.env')), false)
    assert.equal(existsSync(join(workspaces.members.verifier.path, '.env')), false)
  } finally {
    if (previous === undefined) delete process.env.CREW_COPY_ROOT
    else process.env.CREW_COPY_ROOT = previous
    rmSync(source, { recursive: true, force: true })
    rmSync(copies, { recursive: true, force: true })
  }
})

test('a plain directory lets one executor work in place, and refuses a second', () => {
  // 消息一直写着“只能有一个”，代码以前把第一位也挡了：那是评测房间里执行官开不出来的原因。
  const { addMember } = requireDirect()
  const room = { sourceRepo: '/tmp/source', members: [], ports: {} }
  const first = addMember({ room, member: { id: 'a', role: 'worker', roleKind: 'executor' } })
  assert.equal(first.kind, 'direct')
  room.members.push({ id: 'a', role: 'worker', roleKind: 'executor' })
  assert.throws(
    () => addMember({ room, member: { id: 'b', role: 'worker', roleKind: 'executor' } }),
    /只能有一个执行官/,
  )
})
