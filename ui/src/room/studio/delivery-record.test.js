import assert from 'node:assert/strict'
import test from 'node:test'
import { deliveryRecord } from './delivery-record.js'

test('the delivery record carries goal, results, verdicts and files', () => {
  const room = {
    name: '导出交付',
    goal: '在根目录写 hello.txt',
    state: 'idle',
    workRound: { id: 'round-1', status: 'completed' },
    branch: 'crew/x/worker',
    stages: [
      { title: '目标对齐', state: 'passed' },
      { title: '写 hello.txt', state: 'passed', deliverable: '根目录的 hello.txt' },
    ],
    members: [{ id: 'verifier', name: '验收员' }],
    messages: [
      { kind: 'evidence', meta: { kind: 'result', stage: 1, resultText: '写好了', changedFiles: ['hello.txt'] } },
      { kind: 'verdict', authorId: 'verifier', text: 'PASS 内容正确', meta: { stage: 1, pass: true } },
    ],
  }
  const text = deliveryRecord(room)
  assert.match(text, /# 导出交付/)
  assert.match(text, /目标：在根目录写 hello\.txt/)
  assert.match(text, /状态：已交付/)
  assert.match(text, /写 hello\.txt — 已完成 · 交付：根目录的 hello\.txt/)
  assert.match(text, /## 结果/)
  assert.match(text, /`hello\.txt` · 写好了/)
  assert.match(text, /通过 · 验收员 · 内容正确/)
  assert.match(text, /hello\.txt/)
  assert.match(text, /分支：crew\/x\/worker/)
})

test('the record shows how many requirements a PASS covered', () => {
  const text = deliveryRecord({
    name: '导出交付',
    goal: '在根目录写 hello.txt',
    state: 'idle',
    workRound: { id: 'round-1', status: 'completed' },
    stages: [{ title: '实现', state: 'passed', deliverable: 'hello.txt' }],
    members: [{ id: 'verifier', name: '验收员' }],
    messages: [{
      kind: 'verdict',
      authorId: 'verifier',
      text: 'PASS 内容正确',
      meta: {
        stage: 0,
        pass: true,
        judgment: {
          version: 1,
          type: 'verdict',
          decision: 'pass',
          reason: '内容正确',
          coverage: [
            { item: 'hello.txt', evidence: '读了 hello.txt' },
            { item: '内容是 hello', evidence: '看到内容为 hello' },
          ],
        },
      },
    }],
  })
  assert.match(text, /通过 · 验收员 · 内容正确 · 核对了 2 条要求/)
})

test('a text-fallback PASS without coverage is marked in the record', () => {
  const text = deliveryRecord({
    name: '导出交付',
    goal: '在根目录写 hello.txt',
    state: 'idle',
    workRound: { id: 'round-1', status: 'completed' },
    stages: [{ title: '实现', state: 'passed', deliverable: 'hello.txt' }],
    members: [{ id: 'verifier', name: '验收员' }],
    messages: [{
      kind: 'verdict',
      authorId: 'verifier',
      text: '通过',
      meta: { stage: 0, pass: true, coverageMissing: true },
    }],
  })
  assert.match(text, /没有逐条核对/)
})

test('an unfinished room still reads honestly', () => {
  const text = deliveryRecord({ name: '半成品', goal: '写点东西', state: 'active', stages: [{ title: '写', state: 'active' }] })
  assert.match(text, /状态：进行中/)
  assert.match(text, /没有记录结果/)
  assert.match(text, /没有验收结论/)
})

test('the record says who judged and whether it was independent', () => {
  const text = deliveryRecord({
    name: '交付',
    goal: '写 hello.txt',
    state: 'idle',
    workRound: { status: 'completed' },
    independenceLabel: '同源复核',
    stages: [{ title: '实现', state: 'passed', deliverable: 'hello.txt' }],
    members: [{ id: 'verifier', name: '验收员' }],
    messages: [{
      kind: 'verdict',
      authorId: 'verifier',
      text: '通过',
      meta: { stage: 0, pass: true },
    }],
  })
  assert.match(text, /复核方式：同源复核/)
  assert.match(text, /通过 · 验收员/)
})

test('an active next round is not recorded as delivered because of the previous one', () => {
  const text = deliveryRecord({
    name: '下一轮',
    goal: '继续做',
    state: 'active',
    activeRoundId: 'round-2',
    workRound: { id: 'round-2', status: 'active' },
    rounds: [{ id: 'round-1', status: 'completed' }],
    stages: [{ title: '继续', state: 'active' }],
  })
  assert.match(text, /状态：进行中/)
  assert.doesNotMatch(text, /状态：已交付/)
})


test('the delivery record states the limits each result ran in', () => {
  const record = deliveryRecord({
    name: '设置页保存',
    goal: '保存后刷新仍生效',
    state: 'idle',
    workRound: { status: 'completed' },
    stages: [{ title: '实现', state: 'passed' }],
    messages: [{
      kind: 'evidence',
      meta: {
        stage: 0,
        kind: 'result',
        grant: {
          work: 'read-write',
          network: 'none',
          capabilities: { gaps: [{ id: 'local-listen', label: '本地监听' }] },
        },
      },
    }],
  })
  assert.match(record, /## 运行限制/)
  assert.match(record, /只写这个包 · 不出网 · 1 项保护不完整：本地监听/)
})

test('the delivery record repeats the denials the platform reported', () => {
  const record = deliveryRecord({
    name: '设置页保存',
    goal: '保存后刷新仍生效',
    state: 'idle',
    workRound: { status: 'completed' },
    stages: [{ title: '实现', state: 'passed' }],
    messages: [
      {
        kind: 'evidence',
        meta: { stage: 0, kind: 'result', grant: { work: 'read-write', network: 'none', capabilities: { gaps: [] } } },
      },
      {
        kind: 'notice',
        text: '被运行限制挡住：试过读 /Users/x/.ssh/id_ed25519',
        meta: { kind: 'denial', operation: 'file-read-data', target: '/Users/x/.ssh/id_ed25519' },
      },
    ],
  })
  assert.match(record, /## 越界/)
  assert.match(record, /- 被运行限制挡住：试过读 \/Users\/x\/\.ssh\/id_ed25519/)
})

test('a delivery without denials has no boundary-alert block', () => {
  const record = deliveryRecord({
    name: '设置页保存',
    goal: '保存后刷新仍生效',
    state: 'idle',
    workRound: { status: 'completed' },
    stages: [{ title: '实现', state: 'passed' }],
    messages: [{ kind: 'evidence', meta: { stage: 0, kind: 'result', grant: { work: 'read-write', network: 'none', capabilities: { gaps: [] } } } }],
  })
  assert.doesNotMatch(record, /## 越界/)
})
