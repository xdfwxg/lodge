import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ContractPanel } from './contract-view.js'

const contract = {
  stageIndex: 1,
  stage: { index: 1, title: '实现导出', deliverable: '导出按钮能用', kind: 'deliverable' },
  goal: '把导出做出来',
  packageSchemaVersion: 1,
  taskContentHash: `sha256:${'a'.repeat(64)}`,
  shortHash: 'aaaaaaaa',
  requirements: [{
    id: 'c1',
    statement: '导出按钮能用',
    observable: '点导出会下载 CSV',
    examples: [{ input: '点导出', expect: '下载 CSV' }],
    acceptanceKind: 'evidence',
    acceptanceWhy: '',
    check: {
      receiptId: 'cr-1',
      status: 'passed',
      command: 'node check.mjs',
      exit: 0,
      vacuous: false,
      mutation: 'killed',
    },
  }, {
    id: 'c2',
    statement: '错误提示说人话',
    observable: '',
    examples: [],
    acceptanceKind: 'judgment',
    acceptanceWhy: '读一遍',
    check: null,
  }],
  contract: {
    revision: 2,
    boundaries: ['只改导出'],
    nonGoals: ['不做移动端'],
    assumptions: ['浏览器支持下载'],
  },
  stageState: 'active',
  outcome: null,
}

test('the contract panel shows what to hand in, examples and check states', () => {
  const html = renderToStaticMarkup(h(ContractPanel, { contract }))
  assert.match(html, /这一步要交/)
  assert.match(html, /导出按钮能用/)
  assert.match(html, /把导出做出来/)
  assert.match(html, /点导出 → 下载 CSV/)
  assert.match(html, /通过/)
  assert.match(html, /node check\.mjs/)
  assert.match(html, /由验收员判断/)
  assert.match(html, /读一遍/)
  assert.match(html, /边界和假设/)
  assert.match(html, /只改导出/)
  assert.match(html, /不做移动端/)
  assert.match(html, /浏览器支持下载/)
  // 只读页：没有“开始/保存/确认”这类决定。
  assert.doesNotMatch(html, /开始/)
  assert.doesNotMatch(html, /保存/)
})

test('a requirement with no check yet says so instead of looking passed', () => {
  const html = renderToStaticMarkup(h(ContractPanel, {
    contract: {
      ...contract,
      requirements: [{
        id: 'c3',
        statement: '还没跑',
        observable: '',
        examples: [],
        acceptanceKind: 'evidence',
        acceptanceWhy: '',
        check: null,
      }],
    },
  }))
  assert.match(html, /还没检查/)
  assert.doesNotMatch(html, /通过/)
})

test('no contract, no panel', () => {
  assert.equal(ContractPanel({ contract: null }), null)
})
