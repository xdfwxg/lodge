import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ChecksLine, checkOutcomeOf, uniqueChecksOf } from './checks-view.js'

test('a check has four outcomes, and only a real red or a real pass counts', () => {
  assert.equal(checkOutcomeOf({ status: 'passed' }).label, '通过')
  assert.equal(checkOutcomeOf({ status: 'failed' }).label, '没通过')
  assert.equal(checkOutcomeOf({ status: 'passed', vacuous: true }).label, '不算检查')
  assert.match(checkOutcomeOf({ status: 'passed', vacuous: true }).note, /改动前/)
  assert.equal(checkOutcomeOf({ status: 'passed', mutation: 'survived' }).label, '不算检查')
  assert.match(checkOutcomeOf({ status: 'passed', mutation: 'survived' }).note, /实现退回/)
  assert.equal(checkOutcomeOf({ status: 'timeout' }).label, '没跑成')
})

test('the same check from two verifiers is shown once', () => {
  const checks = uniqueChecksOf([
    { checks: [{ id: 'c1', command: 'npm test' }] },
    { checks: [{ id: 'c1', command: 'npm test' }, { id: 'c2', command: 'node c2.mjs' }] },
  ])
  assert.deepEqual(checks.map(check => check.id), ['c1', 'c2'])
})

test('the result card shows a summary and the detail rows', () => {
  const html = renderToStaticMarkup(h(ChecksLine, {
    checks: [
      { id: 'c1', statement: '空格变 -', command: 'npm test', status: 'passed' },
      { id: 'c2', statement: '去掉非法字符', command: 'node c2.mjs', status: 'failed' },
      { id: 'c3', statement: '连续 - 合并', command: 'node c3.mjs', status: 'passed', vacuous: true },
    ],
  }))
  assert.match(html, /检查 1 条通过 · 1 条没通过 · 1 条没算数/)
  assert.match(html, /空格变 -/)
  assert.match(html, /不算检查（改动前也绿）/)
})

test('no checks, no section', () => {
  assert.equal(ChecksLine({ checks: [] }), null)
})
