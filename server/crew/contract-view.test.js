import assert from 'node:assert/strict'
import test from 'node:test'
import { contractViewOf } from './contract-view.js'

const room = {
  id: 'room-1',
  roomType: 'studio',
  workRound: { id: 'round-1' },
  stages: [
    { title: '对齐', kind: 'decision', state: 'passed' },
    { title: '实现导出', kind: 'deliverable', state: 'active' },
  ],
}

const content = {
  schemaVersion: 1,
  roundId: 'round-1',
  stageIndex: 1,
  goal: '把导出做出来',
  stage: {
    index: 1,
    title: '实现导出',
    deliverable: '导出按钮能用',
    kind: 'deliverable',
  },
  acceptance: [{
    id: 'c1',
    statement: '导出按钮能用',
    observable: '点导出会下载 CSV',
    acceptance: { kind: 'evidence', examples: [{ input: '点导出', expect: '下载 CSV' }] },
  }, {
    id: 'c2',
    statement: '错误提示说人话',
    observable: '出错时看到完整句子',
    acceptance: { kind: 'judgment', why: '读一遍' },
  }],
  contract: {
    revision: 2,
    hash: 'sha256:contract',
    boundaries: ['只改导出'],
    nonGoals: ['不做移动端'],
    assumptions: ['浏览器支持下载'],
  },
}

const manifest = (over = {}) => ({
  seq: 1,
  type: 'task.package',
  at: 100,
  payload: {
    packageSchemaVersion: 1,
    taskContentHash: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    content,
    createdAt: 90,
    ...over,
  },
})

const receipt = (over = {}) => ({
  seq: 2,
  type: 'check.receipt',
  at: 200,
  payload: {
    id: 'cr-1',
    taskContentHash: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    deliveryId: 'e-1',
    clauseIds: ['c1'],
    command: 'node check.mjs',
    status: 'passed',
    exit: 0,
    vacuous: false,
    mutationStatus: 'killed',
    ...over,
  },
})

test('the contract view comes from the manifest and its receipts', () => {
  const view = contractViewOf({
    room,
    events: [
      manifest(),
      receipt({ id: 'cr-old', status: 'failed', exit: 1 }),
      receipt(),
    ],
  })

  assert.equal(view.stageIndex, 1)
  assert.equal(view.stage.title, '实现导出')
  assert.equal(view.goal, '把导出做出来')
  assert.equal(view.shortHash, 'aaaaaaaa')
  assert.equal(view.packageSchemaVersion, 1)
  assert.equal(view.contract.revision, 2)
  assert.deepEqual(view.contract.boundaries, ['只改导出'])
  assert.deepEqual(view.requirements[0].examples, [{ input: '点导出', expect: '下载 CSV' }])
  // 同一要求的后一条收据覆盖前一条状态，但 id 保留最后一次的事实。
  assert.equal(view.requirements[0].check.receiptId, 'cr-1')
  assert.equal(view.requirements[0].check.status, 'passed')
  assert.equal(view.requirements[1].check, null)
  assert.equal(view.requirements[1].acceptanceKind, 'judgment')
})

test('receipts from another task content are ignored', () => {
  const view = contractViewOf({
    room,
    events: [
      manifest(),
      receipt({ taskContentHash: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }),
    ],
  })
  assert.equal(view.requirements[0].check, null)
})

test('the view follows the active stage and keeps the latest verdict', () => {
  const view = contractViewOf({
    room,
    events: [
      manifest(),
      receipt(),
      { seq: 3, type: 'verdict.recorded', at: 300, payload: { stage: 1, pass: false, reason: '例子没对上' } },
    ],
  })
  assert.deepEqual(view.outcome, { pass: false, at: 300, reason: '例子没对上' })
})

test('one passing verdict does not mark the step passed before quorum', () => {
  const view = contractViewOf({
    room,
    events: [
      manifest(),
      { seq: 3, type: 'verdict.recorded', at: 300, payload: { stage: 1, pass: true, reason: '' } },
    ],
  })
  assert.equal(view.outcome, null)
})

test('a round keeps every stage contract and selects the active one', () => {
  const second = manifest({
    taskContentHash: `sha256:${'c'.repeat(64)}`,
    content: {
      ...content,
      stageIndex: 2,
      stage: { index: 2, title: '发布', deliverable: '上线', kind: 'deliverable' },
      acceptance: [],
    },
  })
  const view = contractViewOf({
    room: {
      ...room,
      stages: [...room.stages, { title: '发布', kind: 'deliverable', state: 'pending' }],
    },
    events: [manifest(), second],
  })
  assert.equal(view.stageIndex, 1)
  assert.deepEqual(view.contracts.map(contract => contract.stageIndex), [1, 2])
  assert.equal(contractViewOf({
    room: {
      ...room,
      stages: [...room.stages, { title: '发布', kind: 'deliverable', state: 'pending' }],
    },
    events: [manifest(), second],
    stageIndex: 2,
  }).stageIndex, 2)
})

test('a verdict from another round does not decide this one', () => {
  const view = contractViewOf({
    room,
    events: [
      manifest(),
      { seq: 3, type: 'verdict.recorded', roundId: 'round-old', at: 300, payload: { stage: 1, pass: false, reason: '旧轮' } },
    ],
  })
  assert.equal(view.outcome, null)
})

test('without a manifest there is no contract to show', () => {
  assert.equal(contractViewOf({ room, events: [] }), null)
  assert.equal(contractViewOf({ room: { ...room, roomType: 'chat' }, events: [manifest()] }), null)
})

test('an active step without a manifest does not borrow the previous one', () => {
  const next = {
    ...room,
    stages: [
      room.stages[0],
      { ...room.stages[1], state: 'passed' },
      { title: '发布', kind: 'deliverable', state: 'active' },
    ],
  }
  assert.equal(contractViewOf({ room: next, events: [manifest()] }), null)
})
