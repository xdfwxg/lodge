import assert from 'node:assert/strict'
import test from 'node:test'
import { verificationObligationsOf } from './verification-obligations.js'

const outcome = (id, acceptance, statement = `${id} outcome`) => ({ id, statement, observable: statement, acceptance })

const roomOf = ({ contract = true, outcomes = null, clauseIds = ['o1', 'o2', 'o3'], revision = 1 } = {}) => ({
  id: 'room-1',
  plan: contract
    ? {
      contract: {
        revision,
        outcomes: outcomes ?? [
          outcome('o1', { kind: 'evidence', visual: false }),
          outcome('o2', { kind: 'evidence', visual: false, examples: [{ input: 'node check.mjs', expect: 'ok' }] }),
          outcome('o3', { kind: 'judgment', visual: true, why: '看图判断姿态' }),
        ],
      },
    }
    : { contract: null },
  stages: [{
    title: '实现',
    kind: 'deliverable',
    state: 'active',
    deliverable: 'report.md',
    clauseIds,
    contractRevision: revision,
    reviewers: ['verifier'],
  }],
  members: [{ id: 'verifier', role: 'verifier', roleKind: 'verifier' }],
  previews: [{ id: 'p1', stage: 0 }],
})

const messagesOf = ({ revision = 1, verdict = null } = {}) => {
  const messages = [{
    id: 'e1', seq: 1, kind: 'evidence', authorId: 'executor',
    meta: { stage: 0, kind: 'result', contractRevision: revision },
  }]
  if (verdict !== null) {
    messages.push({
      id: 'v1', seq: 2, kind: 'verdict', authorId: 'verifier',
      meta: { stage: 0, pass: verdict === 'pass', evidenceId: 'e1', contractRevision: revision, judgment: verdict === 'pass'
        ? {
          decision: 'pass',
          coverage: [{ item: 'o2 outcome', evidence: '跑了 check.mjs' }],
          judgments: [{ clauseId: 'o3', decision: 'pass', evidence: '看了预览' }],
        }
        : {
          decision: 'reject',
          coverageGaps: [{ clauseId: 'o2', why: '例子没覆盖' }],
          judgments: [],
        } },
    })
  }
  return messages
}

const receipt = ({ clauseIds = ['o1'], status = 'passed', vacuous = false, mutationStatus = 'killed', contractRevision = null } = {}) => ({
  type: 'check.receipt',
  payload: {
    id: `cr-${clauseIds.join('-')}-${status}`,
    deliveryId: 'e1',
    clauseIds,
    status,
    vacuous,
    mutationStatus,
    ...(contractRevision === null ? {} : { contractRevision }),
  },
})

test('risk and verification depth follow blast radius, uncertainty and receipt settlement', () => {
  const report = verificationObligationsOf({
    room: roomOf(),
    messages: messagesOf({ verdict: 'pass' }),
    events: [receipt()],
  })
  const byId = Object.fromEntries(report.obligations.map(item => [item.clauseId, item]))
  // 机器要求有绑定收据：低风险，平台就能结清。
  assert.equal(byId.o1.risk, 'low')
  assert.equal(byId.o1.depth, 'machine')
  // 有例子的语义要求还没有绑定收据：常规风险，要验收员看。
  assert.equal(byId.o2.risk, 'normal')
  assert.equal(byId.o2.depth, 'review')
  // 只能人判断的视觉要求：高风险，深度是人。
  assert.equal(byId.o3.risk, 'high')
  assert.equal(byId.o3.depth, 'human')
  assert.equal(report.counts.highRisk, 1)
})

test('a binding receipt settles an example clause to machine depth', () => {
  const report = verificationObligationsOf({
    room: roomOf(),
    messages: messagesOf(),
    events: [receipt({ clauseIds: ['o2'] })],
  })
  const o2 = report.obligations.find(item => item.clauseId === 'o2')
  assert.equal(o2.risk, 'low')
  assert.equal(o2.depth, 'machine')
  // 绑定收据结清了这一条：没有判定也算 verified，和深度一致。
  assert.equal(o2.state, 'verified')
})

test('writing a protected file makes every clause of that stage high risk', () => {
  const room = roomOf()
  room.stages[0].packages = [{ title: '升级', files: ['package.json'], clauseIds: ['o1', 'o2', 'o3'] }]
  const report = verificationObligationsOf({ room, messages: messagesOf(), events: [receipt()] })
  const o1 = report.obligations.find(item => item.clauseId === 'o1')
  assert.equal(o1.risk, 'high')
  // 高风险不会被一条绿检查结清：深度仍要验收员。
  assert.equal(o1.depth, 'review')
})

test('an obligation is ready only when its earlier dependency steps are passed', () => {
  const room = {
    plan: {
      contract: {
        revision: 1,
        outcomes: [
          { id: 'o1', statement: 'a', observable: 'a', acceptance: { kind: 'evidence' } },
          { id: 'o2', statement: 'b', observable: 'b', dependsOn: ['o1'], acceptance: { kind: 'evidence' } },
        ],
      },
    },
    stages: [
      { title: '一', kind: 'deliverable', state: 'active', clauseIds: ['o1'], contractRevision: 1 },
      { title: '二', kind: 'deliverable', state: 'active', clauseIds: ['o2'], contractRevision: 1 },
    ],
    members: [],
  }
  const waiting = verificationObligationsOf({ room, messages: [], events: [] })
  assert.equal(waiting.obligations.find(item => item.clauseId === 'o2').ready, false)
  room.stages[0].state = 'passed'
  const ready = verificationObligationsOf({ room, messages: [], events: [] })
  assert.equal(ready.obligations.find(item => item.clauseId === 'o2').ready, true)
  assert.equal(ready.counts.ready, 2)
})

test('a machine clause is verified by its receipt, a semantic clause by the verdict', () => {
  const report = verificationObligationsOf({
    room: roomOf(),
    messages: messagesOf({ verdict: 'pass' }),
    events: [receipt()],
  })
  const byId = Object.fromEntries(report.obligations.map(item => [item.clauseId, item]))
  assert.equal(byId.o1.verification, 'machine')
  assert.equal(byId.o1.owner, 'platform')
  assert.equal(byId.o1.state, 'verified')
  assert.equal(byId.o2.verification, 'semantic')
  assert.equal(byId.o2.owner, 'verifier')
  assert.equal(byId.o2.state, 'verified')
  assert.equal(byId.o3.verification, 'visual')
  assert.equal(byId.o3.owner, 'human')
  assert.equal(byId.o3.state, 'open')
  assert.equal(report.counts.total, 3)
  assert.equal(report.counts.verified, 2)
  assert.equal(report.counts.open, 1)
  assert.equal(report.counts.human, 1)
})

test('a red receipt rejects only its clause and routes it to the executor', () => {
  const report = verificationObligationsOf({
    room: roomOf(),
    messages: messagesOf({ verdict: 'pass' }),
    events: [receipt({ status: 'failed' })],
  })
  const o1 = report.obligations.find(item => item.clauseId === 'o1')
  assert.equal(o1.state, 'rejected')
  assert.equal(o1.route, 'executor')
  // 同一份交付里别的 clause 不受影响。
  assert.equal(report.obligations.find(item => item.clauseId === 'o2').state, 'verified')
})

test('a stage the person released records its obligations as waived', () => {
  const messages = messagesOf()
  messages.push({
    id: 'v1', seq: 2, kind: 'verdict', authorId: 'verifier',
    meta: {
      stage: 0,
      pass: false,
      evidenceId: 'e1',
      contractRevision: 1,
      judgment: { decision: 'reject', judgments: [{ clauseId: 'o2', decision: 'fail', evidence: '例子不过' }] },
    },
  })
  messages.push({ id: 'r1', seq: 3, kind: 'system', meta: { kind: 'human_release', stage: 0 } })
  const report = verificationObligationsOf({ room: roomOf(), messages, events: [receipt({ status: 'failed' })] })
  assert.equal(report.obligations.every(item => item.state === 'waived'), true)
  assert.equal(report.counts.waived, 3)
  assert.equal(report.counts.rejected, 0)
})

test('a clause the verifier could not judge routes to the planner and is not verified', () => {
  // “判不了”不是交付错，也不是通过：义务停在 rejected，主人是规划师。
  const messages = messagesOf()
  messages.push({
    id: 'v1', seq: 2, kind: 'verdict', authorId: 'verifier',
    meta: {
      stage: 0,
      pass: true,
      evidenceId: 'e1',
      contractRevision: 1,
      judgment: {
        decision: 'pass',
        coverage: [{ item: 'o2 outcome', evidence: '跑了例子' }],
        judgments: [{ clauseId: 'o2', decision: 'uncertain', evidence: '例子没法判断边界' }],
      },
    },
  })
  const report = verificationObligationsOf({ room: roomOf(), messages, events: [receipt()] })
  const byId = Object.fromEntries(report.obligations.map(item => [item.clauseId, item]))
  assert.equal(byId.o2.state, 'rejected')
  assert.equal(byId.o2.route, 'planner')
  // 同一票里别的语义要求不受影响。
  assert.equal(byId.o1.state, 'verified')
})

test('a coverage gap on a clause routes to the planner, not the executor', () => {
  const report = verificationObligationsOf({
    room: roomOf(),
    messages: messagesOf({ verdict: 'reject' }),
    events: [receipt()],
  })
  const o2 = report.obligations.find(item => item.clauseId === 'o2')
  assert.equal(o2.state, 'rejected')
  assert.equal(o2.route, 'planner')
})

test('receipts from a stale contract revision do not verify the new one', () => {
  const report = verificationObligationsOf({
    room: roomOf({ revision: 2 }),
    messages: messagesOf({ revision: 1, verdict: 'pass' }),
    events: [receipt()],
  })
  const o1 = report.obligations.find(item => item.clauseId === 'o1')
  assert.equal(o1.state, 'open')
  // 旧票也不进新契约：没有当前版本的 verdict，语义义务保持 open。
  assert.equal(report.obligations.find(item => item.clauseId === 'o2').state, 'open')
})

test('a legacy room without a contract gets one semantic clause per deliverable', () => {
  const report = verificationObligationsOf({
    room: roomOf({ contract: false, clauseIds: [] }),
    messages: [],
    events: [],
  })
  assert.equal(report.obligations.length, 1)
  assert.equal(report.obligations[0].clauseId, null)
  assert.equal(report.obligations[0].verification, 'semantic')
  assert.equal(report.obligations[0].label, 'report.md')
  assert.equal(report.obligations[0].state, 'open')
})

test('a clause the verifier judged pass stays verified when another clause is rejected', () => {
  // 同一票里 c1 不过、c2 判过：返工只该带 c1，不能把 c2 再讲一遍。
  const messages = messagesOf()
  messages.push({
    id: 'v1', seq: 2, kind: 'verdict', authorId: 'verifier',
    meta: {
      stage: 0,
      pass: false,
      evidenceId: 'e1',
      contractRevision: 1,
      judgment: {
        decision: 'reject',
        judgments: [
          { clauseId: 'o1', decision: 'fail', evidence: '跑不起来' },
          { clauseId: 'o2', decision: 'pass', evidence: '例子对上了' },
        ],
      },
    },
  })
  const report = verificationObligationsOf({ room: roomOf(), messages, events: [receipt({ status: 'failed' })] })
  const byId = Object.fromEntries(report.obligations.map(item => [item.clauseId, item]))
  assert.equal(byId.o1.state, 'rejected')
  assert.equal(byId.o2.state, 'verified')
})

test('a recheck receipt binds to the current revision; a stale receipt does not', () => {
  // 契约改版后重新复核：新收据带着新版本，旧收据没有版本又来自旧交付，不算。
  const fresh = verificationObligationsOf({
    room: roomOf({ revision: 2 }),
    messages: messagesOf({ revision: 1 }),
    events: [receipt({ contractRevision: 2 })],
  })
  assert.equal(fresh.obligations.find(item => item.clauseId === 'o1').state, 'verified')

  const stale = verificationObligationsOf({
    room: roomOf({ revision: 2 }),
    messages: messagesOf({ revision: 1 }),
    events: [receipt()],
  })
  assert.equal(stale.obligations.find(item => item.clauseId === 'o1').state, 'open')
})

test('an outcome without an acceptance declaration is semantic, not machine', () => {
  // 老契约的 outcome 可能没有 acceptance。当成 machine 会让机器门要求一条永远交不出的检查。
  const report = verificationObligationsOf({
    room: roomOf({ outcomes: [{ id: 'o1', statement: '老要求' }], clauseIds: ['o1'] }),
    messages: messagesOf(),
    events: [],
  })
  const o1 = report.obligations.find(item => item.clauseId === 'o1')
  assert.equal(o1.verification, 'semantic')
  assert.equal(o1.owner, 'verifier')
})

test('a later run of the same check replaces an earlier one; an unrun check is not red', () => {
  const room = roomOf()
  const messages = messagesOf()
  const unrun = receipt({ status: 'error' })
  const green = receipt({ status: 'passed' })
  // 同一条命令：最后一次跑绿，历史里那次没跑成不算数。
  const recovered = verificationObligationsOf({ room, messages, events: [unrun, green] })
  assert.equal(recovered.obligations.find(item => item.clauseId === 'o1').state, 'verified')
  // 反过来：最后一次没跑成，不算执行官没做到，也不判红。
  const stalled = verificationObligationsOf({ room, messages, events: [green, unrun] })
  assert.equal(stalled.obligations.find(item => item.clauseId === 'o1').state, 'open')
})

test('proof and verifier receipts do not stand in for the contract check', () => {
  const room = roomOf()
  const messages = messagesOf()
  const report = verificationObligationsOf({
    room,
    messages,
    events: [
      { ...receipt(), payload: { ...receipt().payload, origin: 'delivered' } },
      { ...receipt(), payload: { ...receipt().payload, origin: 'verifier' } },
    ],
  })
  assert.equal(report.obligations.find(item => item.clauseId === 'o1').state, 'open')
})
