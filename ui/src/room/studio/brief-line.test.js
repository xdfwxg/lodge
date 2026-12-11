import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StudioBriefLine } from './brief-line.js'

const room = over => ({
  id: 'room-1',
  state: 'active',
  members: [{ id: 'verifier', name: '验收员', role: 'verifier' }],
  busyMembers: [],
  stages: [{ title: '写导出', kind: 'deliverable', state: 'active' }],
  messages: [{ kind: 'verdict', authorId: 'verifier', meta: { pass: true, stage: 0, judgment: { reason: '点导出会下载 CSV' } } }],
  verification: {
    counts: { total: 3, verified: 2, open: 1, rejected: 0, waived: 0, human: 0, highRisk: 1 },
    obligations: [],
  },
  ...over,
})

test('the line reads once: step and who, then what is proven and who proved it', () => {
  const html = renderToStaticMarkup(h(StudioBriefLine, { room: room({ busyMembers: [] }) }))
  assert.match(html, /data-room-brief/)
  assert.match(html, /写导出/)
  assert.match(html, /已验 2\/3/)
  assert.match(html, /1 条高风险/)
  assert.match(html, /最新：点导出会下载 CSV（验收员验的）/)
})

test('the per-clause ledger names what is verified, waived, failed or still open', () => {
  const html = renderToStaticMarkup(h(StudioBriefLine, {
    room: room({
      messages: [{
        kind: 'verdict',
        authorId: 'verifier',
        meta: { pass: true, stage: 0, judgment: { judgments: [{ clauseId: 'c1', decision: 'pass' }] } },
      }],
      verification: {
        counts: { total: 3, verified: 1, open: 1, rejected: 1, waived: 0, human: 0, highRisk: 1 },
        obligations: [
          { stage: 0, clauseId: 'c1', label: '导出可用', state: 'verified', risk: 'normal', depth: 'machine' },
          { stage: 0, clauseId: 'c2', label: '错误提示看得懂', state: 'rejected', risk: 'normal', depth: 'review', route: 'executor' },
          { stage: 0, clauseId: 'c3', label: '旧格式保留', state: 'open', risk: 'high', depth: 'human' },
        ],
      },
    }),
  }))
  assert.match(html, /<details/)
  assert.match(html, /逐条：已验 1\/3 · 1 条没过 · 1 条待判/)
  assert.match(html, /导出可用/)
  assert.match(html, /已验（验收员）/)
  assert.match(html, /错误提示看得懂/)
  assert.match(html, /没过 · 等执行官改/)
  assert.match(html, /旧格式保留/)
  assert.match(html, /待判 · 等你看/)
  assert.match(html, /高风险/)
})

test('a pending decision adds exactly one action, and the card keeps the real one', () => {
  const html = renderToStaticMarkup(h(StudioBriefLine, {
    room: room({ pendingDecision: { status: 'open', title: '要不要保留旧格式' } }),
    onDecision: () => {},
  }))
  assert.match(html, /去处理/)
  assert.match(html, /要不要保留旧格式/)
  assert.equal((html.match(/<button/g) ?? []).length, 1)
})
