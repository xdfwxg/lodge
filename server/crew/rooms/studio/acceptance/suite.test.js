import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { readAcceptanceSuite, rememberAcceptanceChecks } from './suite.js'

const dir = mkdtempSync(join(tmpdir(), 'lodge-suite-'))
process.env.LODGE_ACCEPTANCE_DIR = dir

test.after(() => {
  rmSync(dir, { recursive: true, force: true })
  delete process.env.LODGE_ACCEPTANCE_DIR
})

test('checks that bound the change or caught a rejection are kept, once', () => {
  const kept = rememberAcceptanceChecks({
    projectId: 'p-1',
    checks: [
      { id: 'c1', statement: '空格变 -', command: 'node check.mjs', status: 'passed', vacuous: false },
      { id: 'c2', statement: '旧的也绿', command: 'npm test', status: 'passed', vacuous: true },
      // 跑红的检查刚抓到过问题，也要留下。
      { id: 'c3', statement: '跑红了', command: 'node bad.mjs', status: 'failed', vacuous: false },
      // 同一条再交一次，不重复进套件。
      { id: 'c1', statement: '空格变 -', command: 'node check.mjs', status: 'passed', vacuous: false },
    ],
  })
  // 重新验证过的挪到末尾：满了以后先淘汰最久没被验证的那条。
  assert.deepEqual(kept.map(item => item.command), ['node bad.mjs', 'node check.mjs'])
  assert.deepEqual(readAcceptanceSuite('p-1').map(item => item.command), ['node bad.mjs', 'node check.mjs'])
})

test('a second pass adds to the suite instead of replacing it', () => {
  rememberAcceptanceChecks({
    projectId: 'p-2',
    checks: [{ id: 'a', statement: 'A', command: 'node a.mjs', status: 'passed', vacuous: false }],
  })
  const kept = rememberAcceptanceChecks({
    projectId: 'p-2',
    checks: [{ id: 'b', statement: 'B', command: 'node b.mjs', status: 'passed', vacuous: false }],
  })
  assert.deepEqual(kept.map(item => item.command), ['node a.mjs', 'node b.mjs'])
})

test('no project means no suite', () => {
  assert.deepEqual(readAcceptanceSuite(''), [])
  assert.deepEqual(rememberAcceptanceChecks({ projectId: '', checks: [] }), [])
})

test('a check that let the contract example fail is not kept as project acceptance', () => {
  // 平台跑绿的检查放过了和契约例子矛盾的实现：它没盯住那句要求，不该当成下个任务的判据。
  const kept = rememberAcceptanceChecks({
    projectId: 'p-mismatch',
    checks: [
      { id: 'blind', statement: '放过了', command: 'npm test', status: 'passed', exampleProbe: { status: 'mismatched' } },
      { id: 'real', statement: '盯住了', command: 'node real.mjs', status: 'passed' },
    ],
  })
  assert.deepEqual(kept.map(item => item.command), ['node real.mjs'])
})

test('an executor check that only binds through mutation still goes into the suite, with its example', () => {
  // 执行官写的检查常带新测试：起点上也绿，但把实现退回后会红——这就算绑住了这次改动。
  const kept = rememberAcceptanceChecks({
    projectId: 'p-3',
    checks: [{
      id: 'c9',
      statement: '标点会被去掉',
      command: 'node --test test/slug.test.js',
      status: 'passed',
      vacuous: true,
      mutation: 'killed',
      examples: [{ input: 'A_B!', expect: 'ab' }],
    }],
  })
  assert.deepEqual(kept.map(item => item.command), ['node --test test/slug.test.js'])
  assert.deepEqual(readAcceptanceSuite('p-3')[0].examples, [{ input: 'A_B!', expect: 'ab' }])
})

test('a full suite keeps the checks verified most recently', () => {
  rememberAcceptanceChecks({
    projectId: 'p-4',
    checks: Array.from({ length: 40 }, (_, index) => ({
      id: `c${index}`, statement: `要求 ${index}`, command: `node check-${index}.mjs`, status: 'passed', vacuous: false,
    })),
  })
  const kept = rememberAcceptanceChecks({
    projectId: 'p-4',
    checks: [{ id: 'new', statement: '新验证的', command: 'node newest.mjs', status: 'passed', vacuous: false }],
  })
  assert.equal(kept.length, 40)
  assert.equal(kept.at(-1).command, 'node newest.mjs')
  assert.equal(kept[0].command, 'node check-1.mjs')
})
