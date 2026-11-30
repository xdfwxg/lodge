import assert from 'node:assert/strict'
import test from 'node:test'
import { addedFilesOf, allowedFilesFor, clauseIdsOf, filesOutsidePackage, grantsOf, ownsProofFileFor, packageOfWorker, reservedFilesFor, withGrants } from './write-boundary.js'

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

test('parallel packages map to executors in order; each executor writes only its own proof shard', () => {
  assert.deepEqual(allowedFilesFor({ room: room(), stage: stage(), memberId: 'a' }), ['src/export.js', 'lodge-proof.json', 'lodge-proof/1.json'])
  assert.deepEqual(allowedFilesFor({ room: room(), stage: stage(), memberId: 'b' }), ['README.md', 'lodge-proof.json', 'lodge-proof/2.json'])
})

test('the orchestration recorded on the round still splits packages per executor', () => {
  // 房间字段没有 orchestration、只有轮次上有时，也不能退化成“谁都能写”。
  const roundScoped = { orchestration: null, workRound: { orchestration: 'parallel' }, members: room().members }
  assert.deepEqual(allowedFilesFor({ room: roundScoped, stage: stage(), memberId: 'b' }), ['README.md', 'lodge-proof.json', 'lodge-proof/2.json'])
})

test('a single executor owns every package in the stage', () => {
  assert.deepEqual(allowedFilesFor({ room: room({ orchestration: 'pipeline' }), stage: stage(), memberId: 'a' }), [
    'src/export.js',
    'README.md',
    'lodge-proof.json',
    'lodge-proof',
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

test('only new files the proof names are allowed outside the package', () => {
  const proofText = JSON.stringify({ entry: 'sh tools/prove.sh', steps: [{ run: 'sh tools/prove.sh' }] })
  // 新加 + 证明点名 → 放行（证明脚本是这一步的交付）。
  assert.deepEqual(filesOutsidePackage({
    files: ['tools/prove.sh'],
    allowed: ['hello.txt'],
    added: ['tools/prove.sh'],
    proofText,
  }), [])
  // 新加、但证明没提 → 仍然越界（防止借证明名头夹带）。
  assert.deepEqual(filesOutsidePackage({
    files: ['tools/other.sh'],
    allowed: ['hello.txt'],
    added: ['tools/other.sh'],
    proofText,
  }), ['tools/other.sh'])
  // 证明入口所在目录里的新辅助脚本：入口 import 它们，同一个证明。
  assert.deepEqual(filesOutsidePackage({
    files: ['tools/prove.sh', 'tools/helper.mjs'],
    allowed: ['hello.txt'],
    added: ['tools/prove.sh', 'tools/helper.mjs'],
    proofText,
  }), [])
  // 包里的入口被证明点名去跑时，同目录的新辅助脚本也是证明的一部分。
  assert.deepEqual(filesOutsidePackage({
    files: ['tools/check.mjs', 'tools/selftest.mjs'],
    allowed: ['hello.txt', 'tools/check.mjs'],
    added: ['tools/selftest.mjs'],
    proofText: JSON.stringify({ entry: 'node tools/check.mjs', steps: [{ run: 'node tools/check.mjs' }] }),
  }), [])
  // 别的目录里的新文件不能借同一个证明夹带。
  assert.deepEqual(filesOutsidePackage({
    files: ['tools/prove.sh', 'src/sneaky.js'],
    allowed: ['hello.txt'],
    added: ['tools/prove.sh', 'src/sneaky.js'],
    proofText,
  }), ['src/sneaky.js'])
  // 改已有文件、即使证明提到 → 越界（越界修改不在放行范围）。
  assert.deepEqual(filesOutsidePackage({
    files: ['tools/prove.sh'],
    allowed: ['hello.txt'],
    added: [],
    proofText,
  }), ['tools/prove.sh'])
})

test('a whole new directory reported by git status is still a set of new files', () => {
  // 真房：git status 把新写的 test/ 收成一行 `?? test/`，写边界没认出来，
  // 把执行官新加、证明也点名的 test/check.test.mjs 退回了；复核时那条检查就成了红的。
  const proofText = JSON.stringify({ entry: 'node tools/check.mjs', steps: [{ run: 'node --test test/check.test.mjs' }] })
  assert.deepEqual(filesOutsidePackage({
    files: ['tools/check.mjs', 'test/check.test.mjs'],
    allowed: ['hello.txt', 'tools/check.mjs'],
    added: ['test/'],
    proofText,
  }), [])
  // 目录里的新文件没有被证明点名：仍然越界。
  assert.deepEqual(filesOutsidePackage({
    files: ['tools/check.mjs', 'test/check.test.mjs'],
    allowed: ['hello.txt', 'tools/check.mjs'],
    added: ['test/'],
    proofText: JSON.stringify({ entry: 'node tools/check.mjs' }),
  }), ['test/check.test.mjs'])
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
  }), ['src/export.js', 'lodge-proof.json', 'lodge-proof'])
})

test('the package that owns lodge-proof.json keeps it at the root', () => {
  // 并行时只有一个包认领证明文件：它留在根目录，别人写的根证明才挪成分片。
  const parallel = {
    orchestration: 'parallel',
    members: [{ id: 'a', role: 'worker' }, { id: 'b', role: 'worker' }],
    stages: [{
      assignees: ['a', 'b'],
      packages: [
        { files: ['hello.txt'], clauseIds: ['c1'] },
        { files: ['lodge-proof.json'], clauseIds: ['c2'] },
      ],
    }],
  }
  assert.equal(ownsProofFileFor({ room: parallel, stage: parallel.stages[0], memberId: 'a' }), false)
  assert.equal(ownsProofFileFor({ room: parallel, stage: parallel.stages[0], memberId: 'b' }), true)
  // 单执行官拿走全部包时，他自然拥有证明文件。
  assert.equal(ownsProofFileFor({ room: { ...parallel, orchestration: 'pipeline' }, stage: parallel.stages[0], memberId: 'a' }), true)
})

test('another package’s proof shard is reserved: naming it in the proof does not excuse it', () => {
  // 真房演练：执行官 2 补写 1.json “补齐核心交付”，两条分支就在同一个分片上撞车。
  const proofText = JSON.stringify({ cases: [{ run: 'node tools/check.mjs' }], note: 'lodge-proof/1.json 同步' })
  assert.deepEqual(reservedFilesFor({ room: room(), stage: stage(), memberId: 'b' }), [
    'src/export.js',
    'lodge-proof/1.json',
  ])
  assert.deepEqual(filesOutsidePackage({
    files: ['lodge-proof/1.json'],
    allowed: allowedFilesFor({ room: room(), stage: stage(), memberId: 'b' }),
    added: ['lodge-proof/1.json'],
    proofText,
    reserved: reservedFilesFor({ room: room(), stage: stage(), memberId: 'b' }),
  }), ['lodge-proof/1.json'])
  // 自己的分片照常可写，证明点名也照常放行自己的证明脚本。
  assert.deepEqual(filesOutsidePackage({
    files: ['lodge-proof/2.json'],
    allowed: allowedFilesFor({ room: room(), stage: stage(), memberId: 'b' }),
    added: ['lodge-proof/2.json'],
    proofText,
    reserved: reservedFilesFor({ room: room(), stage: stage(), memberId: 'b' }),
  }), [])
})

test('a repair turn may write exactly the files its handoff named as conflicting', () => {
  const scope = ['lodge-proof/1.json', 'src/export.js']
  assert.deepEqual(allowedFilesFor({ room: room(), stage: stage(), memberId: 'b', scope }), [
    'README.md',
    'lodge-proof/1.json',
    'src/export.js',
    'lodge-proof.json',
    'lodge-proof/2.json',
  ])
  // 点名解冲突的文件不再算“别人的”：否则唯一被派去修的人反而写不了它。
  assert.deepEqual(reservedFilesFor({ room: room(), stage: stage(), memberId: 'b', scope }), [])
  // 没有范围的普通回合照常按包划线。
  assert.deepEqual(reservedFilesFor({ room: room(), stage: stage(), memberId: 'a' }), [
    'README.md',
    'lodge-proof/2.json',
  ])
})

test('the room ledger no longer grants a repair scope: only the handoff does', () => {
  // 别的执行官先合成功会清掉 stageRepairs；边界不读它，正在跑的修复回合不会被退回。
  const ledgerOnly = {
    ...room(),
    stageRepairs: { 1: { attempts: 1, worker: 'b', files: ['lodge-proof/1.json'] } },
  }
  assert.deepEqual(allowedFilesFor({ room: ledgerOnly, stage: stage(), memberId: 'b' }), [
    'README.md',
    'lodge-proof.json',
    'lodge-proof/2.json',
  ])
  assert.deepEqual(reservedFilesFor({ room: ledgerOnly, stage: stage(), memberId: 'b' }), [
    'src/export.js',
    'lodge-proof/1.json',
  ])
})

test('an approved scope request counts exactly like the package', () => {
  // 执行官当场申请到的文件，和包里写的文件一样算数；放行只记在轮次这一处。
  assert.deepEqual(grantsOf({ room: { scopeGrants: { 1: { b: ['test/check.test.js'] } } }, stageIndex: 1, memberId: 'b' }), ['test/check.test.js'])
  assert.deepEqual(grantsOf({ room: {}, stageIndex: 0, memberId: 'b' }), [])
  assert.deepEqual(withGrants(['src/a.js'], ['test/check.test.js', 'src/a.js']), ['src/a.js', 'test/check.test.js'])
  // 没有包（allowed 为 null）时不限；放行不改变这一点。
  assert.equal(withGrants(null, ['x']), null)
})
