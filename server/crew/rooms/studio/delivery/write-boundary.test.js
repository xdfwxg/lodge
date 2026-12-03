import assert from 'node:assert/strict'
import test from 'node:test'
import { addedFilesOf, allowedFilesFor, clauseIdsOf, filesOutsidePackage, grantsOf, packageOfWorker, reservedFilesFor, withGrants } from './write-boundary.js'

const room = ({ orchestration = 'parallel' } = {}) => ({
  orchestration,
  members: [
    { id: 'a', role: 'worker' },
    { id: 'b', role: 'worker' },
    { id: 'c', role: 'verifier' },
  ],
})

const stage = over => ({
  packages: [
    { title: '导出', files: ['src/export.js'], clauseIds: ['export'] },
    { title: '说明', files: ['README.md'], clauseIds: ['docs'] },
  ],
  ...over,
})

test('parallel packages map to executors in order; each executor writes only its own package', () => {
  assert.deepEqual(allowedFilesFor({ room: room(), stage: stage(), memberId: 'a' }), ['src/export.js'])
  assert.deepEqual(allowedFilesFor({ room: room(), stage: stage(), memberId: 'b' }), ['README.md'])
})

test('the orchestration recorded on the round still splits packages per executor', () => {
  // 房间字段没有 orchestration、只有轮次上有时，也不能退化成“谁都能写”。
  const roundScoped = { orchestration: null, workRound: { orchestration: 'parallel' }, members: room().members }
  assert.deepEqual(allowedFilesFor({ room: roundScoped, stage: stage(), memberId: 'b' }), ['README.md'])
})

test('a single executor owns every package in the stage', () => {
  assert.deepEqual(allowedFilesFor({ room: room({ orchestration: 'pipeline' }), stage: stage(), memberId: 'a' }), [
    'src/export.js',
    'README.md',
  ])
})

test('without packages the executor keeps the whole workspace', () => {
  assert.equal(allowedFilesFor({ room: room(), stage: { packages: [] }, memberId: 'a' }), null)
  assert.equal(allowedFilesFor({ room: room(), stage: null, memberId: 'a' }), null)
})

test('a member outside the dispatch has no package claim', () => {
  assert.equal(allowedFilesFor({ room: room(), stage: stage({ assignees: ['b'] }), memberId: 'a' }), null)
})

test('clauses follow the same package mapping as the write boundary', () => {
  const packages = [
    { title: '导出', files: ['src/export.js'], clauseIds: ['export', 'docs'] },
    { title: '说明', files: ['README.md'], clauseIds: ['docs', 'readme'] },
  ]
  // 并行：一人一包，clause 跟着包走。
  assert.deepEqual(clauseIdsOf({ packages, assignees: ['a', 'b'], memberId: 'a' }), ['export', 'docs'])
  assert.deepEqual(clauseIdsOf({ packages, assignees: ['a', 'b'], memberId: 'b' }), ['docs', 'readme'])
  // 一个人拿走全部包：clause 合并去重。
  assert.deepEqual(clauseIdsOf({ packages, assignees: ['a'], memberId: 'a' }), ['export', 'docs', 'readme'])
  // 包和写边界是同一份映射：他拿到的那一块就是他能写的那些文件。
  assert.deepEqual(packageOfWorker({ packages, assignees: ['a', 'b'], memberId: 'b' }), packages[1])
  assert.deepEqual(packageOfWorker({ packages, assignees: ['a'], memberId: 'a' }), packages)
  assert.equal(packageOfWorker({ packages, assignees: ['a', 'b'], memberId: 'c' }), null)
})

test('files outside the package are detected, including directory prefixes', () => {
  assert.deepEqual(filesOutsidePackage({
    files: ['src/export.js', 'src/other.js', 'README.md', 'notes/todo.md'],
    allowed: ['src/export.js', 'README.md'],
  }), ['src/other.js', 'notes/todo.md'])
  assert.deepEqual(filesOutsidePackage({
    files: ['src/export/button.js', 'src/export/panel.js', 'src/other.js'],
    allowed: ['src/export/'],
  }), ['src/other.js'])
  assert.deepEqual(filesOutsidePackage({ files: ['src/a.js'], allowed: ['src'] }), [])
})

test('files outside the package are not excused by proof commands', () => {
  // 证明的辅助脚本必须写进工作包；证明命令里提到它，不等于它可以绕过写边界。
  assert.deepEqual(filesOutsidePackage({
    files: ['tools/prove.sh'],
    allowed: ['hello.txt'],
    added: ['tools/prove.sh'],
  }), ['tools/prove.sh'])
})

test('git status tells added files from modified ones', () => {
  assert.deepEqual(addedFilesOf('?? tools/prove.sh\nA  tools/new.mjs\n M src/other.js\nM  src/app.js\n'), [
    'tools/prove.sh',
    'tools/new.mjs',
  ])
  assert.deepEqual(addedFilesOf(''), [])
})

test('absolute package paths normalize against the workspace root', () => {
  assert.deepEqual(allowedFilesFor({
    room: room(),
    stage: { packages: [{ title: '导出', files: ['/tmp/room/src/export.js'] }] },
    memberId: 'a',
    root: '/tmp/room',
  }), ['src/export.js'])
})

test('a repair turn may write exactly the files its handoff named as conflicting', () => {
  const scope = ['lodge-proof/1.json', 'src/export.js']
  assert.deepEqual(allowedFilesFor({ room: room(), stage: stage(), memberId: 'b', scope }), [
    'README.md',
    'lodge-proof/1.json',
    'src/export.js',
  ])
  // 点名解冲突的文件不再算“别人的”：否则唯一被派去修的人反而写不了它。
  assert.deepEqual(reservedFilesFor({ room: room(), stage: stage(), memberId: 'b', scope }), [])
  // 没有范围的普通回合照常按包划线。
  assert.deepEqual(reservedFilesFor({ room: room(), stage: stage(), memberId: 'a' }), ['README.md'])
})

test('the room ledger no longer grants a repair scope: only the handoff does', () => {
  // 别的执行官先合成功会清掉 stageRepairs；边界不读它，正在跑的修复回合不会被退回。
  const ledgerOnly = {
    ...room(),
    stageRepairs: { 1: { attempts: 1, worker: 'b', files: ['src/export.js'] } },
  }
  assert.deepEqual(allowedFilesFor({ room: ledgerOnly, stage: stage(), memberId: 'b' }), [
    'README.md',
  ])
  assert.deepEqual(reservedFilesFor({ room: ledgerOnly, stage: stage(), memberId: 'b' }), ['src/export.js'])
})

test('an approved scope request counts exactly like the package', () => {
  // 执行官当场申请到的文件，和包里写的文件一样算数；放行只记在轮次这一处。
  assert.deepEqual(grantsOf({ room: { scopeGrants: { 1: { b: ['test/check.test.js'] } } }, stageIndex: 1, memberId: 'b' }), ['test/check.test.js'])
  assert.deepEqual(grantsOf({ room: {}, stageIndex: 0, memberId: 'b' }), [])
  assert.deepEqual(withGrants(['src/a.js'], ['test/check.test.js', 'src/a.js']), ['src/a.js', 'test/check.test.js'])
  // 没有包（allowed 为 null）时不限；放行不改变这一点。
  assert.equal(withGrants(null, ['x']), null)
})
