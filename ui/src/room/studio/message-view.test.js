import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { renderStudioMessage } from './message-view.js'

const render = message => renderToStaticMarkup(renderStudioMessage({
  room: { id: 'room-1', messages: [] },
  byId: {
    v1: { id: 'v1', name: '验收员', roleKind: 'verifier' },
    w1: { id: 'w1', name: '执行官', roleKind: 'executor' },
  },
  message,
  timeline: {},
  onAccept: () => {},
  onStageAccept: () => {},
}))

test('a structured verdict shows its reason and findings', () => {
  const html = render({
    id: 'v1',
    kind: 'verdict',
    authorId: 'v1',
    ts: 1,
    text: 'REJECT 缺 beta',
    meta: {
      pass: false,
      stage: 1,
      judgment: {
        version: 1,
        type: 'verdict',
        decision: 'reject',
        reason: '缺 beta',
        findings: [{ title: 'shared.txt 只有 alpha', severity: 'blocker', evidence: 'cat' }],
        actionRequired: '',
        stage: 1,
        evidenceId: 'e1',
        actorId: 'v1',
        at: 1,
        source: 'json',
      },
    },
  })
  assert.match(html, /退回/)
  assert.match(html, /缺 beta/)
  assert.match(html, /阻断 · shared\.txt 只有 alpha/)
})

test('an executor narrative keeps the result paragraph and folds the rest', () => {
  const html = render({
    id: 'c1',
    kind: 'chat',
    authorId: 'w1',
    ts: 1,
    text: 'hello.txt 已经建好了，内容是 hello。\n\n有一点需要说明：工作区不是 git 仓库。',
  })
  assert.match(html, /已经建好了/)
  assert.match(html, /详细说明/)
  assert.match(html, /工作区不是 git 仓库/)
  assert.match(html, /class="code-panel"/)
  assert.match(html, /class="code-panel-label"[^>]*>内容</)
  assert.match(html, /class="code-panel-copy"/)
})

test('a short opener is not treated as the whole result', () => {
  const html = render({
    id: 'e2',
    kind: 'evidence',
    authorId: 'w1',
    ts: 1,
    text: '好的。hello.txt 已经建好了，内容为 hello。',
    meta: { stage: 0, kind: 'result' },
  })
  assert.match(html, /已经建好了/)
  assert.doesNotMatch(html, /详细说明/)
})

test('an executor result keeps the result sentence and folds the explanation', () => {
  const html = render({
    id: 'e1',
    kind: 'evidence',
    authorId: 'w1',
    ts: 1,
    text: '新建 hello.txt，内容为 hello。工作区不是 git 仓库，改用文件清单代替检查。',
    meta: { stage: 0, kind: 'result' },
  })
  assert.match(html, /新建/)
  assert.match(html, /详细说明/)
  assert.match(html, /工作区不是 git 仓库/)
})

test('all findings are shown, not only the first three', () => {
  const findings = Array.from({ length: 5 }, (_, index) => ({
    title: `问题 ${index + 1}`,
    severity: 'major',
    evidence: 'cat',
  }))
  const html = render({
    id: 'v5',
    kind: 'verdict',
    authorId: 'v1',
    ts: 1,
    text: 'REJECT 还有问题',
    meta: {
      pass: false,
      judgment: {
        version: 1,
        type: 'verdict',
        decision: 'reject',
        reason: '还有问题',
        findings,
        actionRequired: '',
        stage: 0,
        evidenceId: 'e1',
        actorId: 'v1',
        at: 1,
        source: 'gate',
      },
    },
  })
  assert.match(html, /问题 5/)
})

test('a verdict without a contract still renders from its text', () => {
  const html = render({
    id: 'v2',
    kind: 'verdict',
    authorId: 'v1',
    ts: 1,
    text: 'PASS 内容正确\n测试通过',
    meta: { pass: true, reason: 'PASS 内容正确\n测试通过', stage: 1, evidenceId: 'e1' },
  })
  assert.match(html, /通过/)
  assert.match(html, /内容正确/)
})

test('a pass with no action does not leave an empty reason fold', () => {
  const html = render({
    id: 'v3',
    kind: 'verdict',
    authorId: 'v1',
    ts: 1,
    text: 'todo.md 三行待办，每行一条，符合目标。',
    meta: {
      pass: true,
      judgment: {
        decision: 'pass',
        reason: 'todo.md 三行待办，每行一条，符合目标。',
        findings: [],
        actionRequired: '无',
      },
    },
  })
  assert.match(html, /符合目标/)
  assert.doesNotMatch(html, /理由/)
})

test('a long verdict summary is clipped with the full reason folded', () => {
  const reason = '读了 tools/check.mjs 全文并亲手跑通过和失败两组，正例退出 0，多一个换行、缺文件、无结尾换行三种反例都退出 1，hello.txt 未动。'
  const html = render({
    id: 'v4',
    kind: 'verdict',
    authorId: 'v1',
    ts: 1,
    text: reason,
    meta: {
      pass: true,
      judgment: { decision: 'pass', reason, findings: [], actionRequired: '无' },
    },
  })
  assert.match(html, /…/)
  assert.match(html, /理由/)
  assert.match(html, /无结尾换行/)
})

test('a handoff is the sender speaking to the next member', () => {
  const room = {
    id: 'room-1',
    messages: [],
    members: [
      { id: 'planner', name: '规划师', roleKind: 'planner' },
      { id: 'executor', name: '执行官', roleKind: 'executor' },
    ],
  }
  const byId = Object.fromEntries(room.members.map(member => [member.id, member]))
  const html = renderToStaticMarkup(renderStudioMessage({
    room,
    byId,
    message: {
      id: 'h1',
      kind: 'handoff',
      from: 'planner',
      to: ['executor'],
      at: 1,
      text: '@执行官 第 1 步「改标题」交给你。',
    },
    timeline: {},
    onAccept: () => {},
    onStageAccept: () => {},
  }))
  assert.match(html, /crew-msg-chat/)
  assert.match(html, /crew-speaker/)
  assert.match(html, /规划师/)
  assert.match(html, /@执行官/)
  assert.doesNotMatch(html, /data-chain="handoff"/)
})

test('a network denial offers the one boundary action while the room waits for a decision', () => {
  const denial = {
    id: 'd1',
    kind: 'system',
    ts: 2,
    text: '被运行限制挡住：试过连到 example.com:80',
    meta: { kind: 'denial', operation: 'network-outbound', target: 'example.com:80' },
  }
  const html = renderToStaticMarkup(renderStudioMessage({
    room: {
      id: 'room-1',
      messages: [denial],
      needsYou: { kind: 'blocked', stage: 1 },
      stages: [{ title: '对齐', state: 'passed' }, { title: '实现', state: 'active' }],
    },
    byId: {},
    message: denial,
    timeline: {},
    onAllowSite: () => {},
  }))
  assert.match(html, /允许 example\.com 并重试这一步/)
  // 房间没有在等人时不出这个动作：它会把“改边界”说成“现在就能重试”。
  const quiet = renderToStaticMarkup(renderStudioMessage({
    room: { id: 'room-1', messages: [denial], stages: [{ title: '实现', state: 'active' }] },
    byId: {},
    message: denial,
    timeline: {},
    onAllowSite: () => {},
  }))
  assert.doesNotMatch(quiet, /并重试这一步/)
})
