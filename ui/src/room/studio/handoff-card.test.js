import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { HandoffCard } from './handoff-card.js'
import { renderStudioMessage } from './message-view.js'

const members = [
  { id: 'planner', name: '规划师', roleKind: 'planner' },
  { id: 'worker', name: '执行官', roleKind: 'executor' },
  { id: 'verifier', name: '验收员', roleKind: 'verifier' },
]
const byId = Object.fromEntries(members.map(member => [member.id, member]))
const room = {
  id: 'room-1',
  members,
  stages: [
    { title: '目标对齐', kind: 'decision', state: 'passed' },
    { title: '第 1 步：写 hello.txt', kind: 'deliverable', state: 'active', stepId: 'goal-1:step-0' },
  ],
}

test('the card builds pills and step from the item, not from the summary', () => {
  const html = renderToStaticMarkup(h(HandoffCard, {
    room,
    byId,
    item: {
      id: 'h1',
      kind: 'handoff',
      from: 'planner',
      to: ['worker'],
      stepId: 'goal-1:step-0',
      stepTitle: '第 1 步：写 hello.txt',
      at: 1,
      text: '@执行官 第 2 步「第 1 步：写 hello.txt」交给你。',
    },
  }))
  assert.match(html, /crew-handoff-card/)
  assert.match(html, /crew-handoff-surface/)
  assert.match(html, /crew-mention[^>]*>@执行官/)
  assert.match(html, /第 1 步「写 hello\.txt」/)
  assert.match(html, /交给你。/)
  assert.doesNotMatch(html, /第 2 步/)
  assert.equal((html.match(/@执行官/g) ?? []).length, 1)
})

test('a platform handoff names the platform instead of a dash', () => {
  const html = renderToStaticMarkup(h(HandoffCard, {
    room,
    byId,
    item: {
      id: 'h-system',
      kind: 'handoff',
      from: 'system',
      actorName: '平台',
      to: ['worker'],
      stepId: 'goal-1:step-0',
      at: 1,
      text: '@执行官 验收退回，按上面的意见重做第 1 步。',
    },
  }))
  assert.match(html, /crew-speaker-name[^>]*>平台</)
  assert.doesNotMatch(html, />—</)
})

test('the engine sits beside the member name as secondary info', () => {
  const html = renderToStaticMarkup(h(HandoffCard, {
    room,
    byId: { ...byId, planner: { ...byId.planner, engineLabel: 'Claude' } },
    item: {
      id: 'h3',
      kind: 'handoff',
      from: 'planner',
      to: ['worker'],
      at: 1,
      text: '交给你。',
    },
  }))
  assert.match(html, /crew-speaker-name[^>]*>规划师</)
  assert.match(html, /crew-speaker-engine[^>]*>Claude</)
})

test('a handoff with no @ in its text still gets pills from to', () => {
  const html = renderToStaticMarkup(h(HandoffCard, {
    room,
    byId,
    item: {
      id: 'h2',
      kind: 'handoff',
      from: 'planner',
      to: ['worker', 'verifier'],
      stepTitle: '写 hello.txt',
      at: 1,
      text: '这一步交给你。',
    },
  }))
  assert.match(html, /@执行官/)
  assert.match(html, /@验收员/)
  assert.match(html, /这一步交给你。/)
})

test('an ordinary member message with @ does not become a blue handoff pill', () => {
  const html = renderToStaticMarkup(renderStudioMessage({
    room,
    byId,
    message: {
      id: 'c1',
      kind: 'chat',
      authorId: 'worker',
      ts: 1,
      text: '@验收员 麻烦看一下这版。',
      meta: {},
    },
    timeline: {},
  }))
  assert.doesNotMatch(html, /crew-mention/)
  assert.match(html, /麻烦看一下这版/)
})
