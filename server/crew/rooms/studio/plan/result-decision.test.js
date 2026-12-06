import assert from 'node:assert/strict'
import test from 'node:test'
import { decideResultReview, decideSelfCheckRetry, decideWorkerDuplicate } from './result-decision.js'

const room = overrides => ({
  id: 'room-1',
  name: '房间',
  repoPath: '/repo',
  members: [{ id: 'worker', role: 'worker', name: '小王' }],
  ...overrides,
})

const proofRun = overrides => ({
  status: 'failed',
  entry: 'npm test',
  output: 'boom',
  entries: [{ entry: 'node --test', exit: 1, output: 'tail', status: 'failed' }],
  steps: [],
  ...overrides,
})

const retry = overrides => decideSelfCheckRetry({
  room: room(),
  proofRun: proofRun(),
  memberId: 'worker',
  stageIndex: 0,
  floor: 0,
  retryAvailable: true,
  ...overrides,
})

test('a green proof, a demo room, or an already-used retry skips the self-check loop', () => {
  assert.deepEqual(retry({ proofRun: proofRun({ status: 'verified' }) }), { action: 'skip' })
  assert.deepEqual(retry({ room: room({ demo: true }) }), { action: 'skip' })
  assert.deepEqual(retry({ room: room({ selfCheckRetries: { '0:0': 1 } }) }), { action: 'skip' })
  assert.deepEqual(retry({ memberId: '' }), { action: 'skip' })
  assert.deepEqual(retry({ retryAvailable: false }), { action: 'skip' })
})

test('a failed proof is handed back with the command, exit code and output tail', () => {
  const decision = retry()
  assert.equal(decision.action, 'retry')
  assert.equal(decision.key, '0:0')
  assert.equal(decision.command, 'node --test')
  assert.equal(decision.exit, 1)
  assert.match(decision.note, /命令：node --test/)
  assert.match(decision.note, /退出码：1/)
  assert.match(decision.note, /输出尾部：\ntail/)
  assert.match(decision.noticeText, /平台的独立自检没通过/)
})

test('a missing proof only retries when the room has a repository path', () => {
  const missing = proofRun({ status: 'missing', entries: [], steps: [], entry: '', output: '' })
  assert.equal(retry({ proofRun: missing }).action, 'retry')
  assert.match(retry({ proofRun: missing }).note, /submit_work 里没有可重跑的 proof/)
  assert.deepEqual(retry({ proofRun: missing, room: room({ repoPath: '' }) }), { action: 'skip' })
})

const messages = overrides => overrides
const handoff = at => ({ type: 'handoff.recorded', at, payload: { reason: 'review' } })
const verdict = (seq, pass) => ({ seq, kind: 'verdict', meta: { stage: 0, pass } })
const prior = overrides => ({ seq: 10, ts: 100, meta: { kind: 'result', candidate: 'c1' }, ...overrides })

test('a new result is sent to review', () => {
  const decision = decideResultReview({ messages: messages([]), stageIndex: 0, floor: 0, prior: undefined, worked: true, acceptedRef: 'c1' })
  assert.deepEqual(decision, { send: true, recheck: false })
})

test('the same covered result is not sent again once review was requested', () => {
  const decision = decideResultReview({
    messages: [prior()],
    events: [handoff(101)],
    stageIndex: 0,
    floor: 5,
    prior: prior(),
    worked: true,
    acceptedRef: 'c1',
  })
  assert.deepEqual(decision, { send: false, recheck: false })
})

test('an empty turn after a rejection keeps the current review instead of reopening it', () => {
  const decision = decideResultReview({
    messages: [prior(), verdict(11, false)],
    stageIndex: 0,
    floor: 5,
    prior: prior(),
    worked: false,
    acceptedRef: 'c1',
  })
  assert.deepEqual(decision, { send: false, recheck: true })
})

test('a rework back to no result does not request review again', () => {
  const decision = decideResultReview({
    messages: [prior({ seq: 10, meta: { kind: 'result', candidate: null, head: null } })],
    stageIndex: 0,
    floor: 5,
    prior: prior({ meta: { kind: 'result', candidate: null, head: null } }),
    worked: false,
    acceptedRef: null,
  })
  assert.deepEqual(decision, { send: false, recheck: false })
})

test('a new result after a rejection is rechecked', () => {
  const decision = decideResultReview({
    messages: [prior(), verdict(11, false)],
    stageIndex: 0,
    floor: 5,
    prior: prior(),
    worked: true,
    acceptedRef: 'c2',
  })
  assert.deepEqual(decision, { send: true, recheck: true })
})

test('an exact repeat of the last evidence is a duplicate', () => {
  const work = { summary: '改好了' }
  assert.equal(decideWorkerDuplicate({ work, turn: { reply: '' }, memberId: 'worker', lastEvidenceText: '改好了' }).duplicated, true)
  assert.equal(decideWorkerDuplicate({ work, turn: { reply: '' }, memberId: 'worker', lastEvidenceText: '别的' }).duplicated, false)
  assert.equal(decideWorkerDuplicate({ work: null, turn: { reply: '  ' }, memberId: 'worker', lastEvidenceText: '' }).duplicated, false)
  assert.equal(decideWorkerDuplicate({ work, turn: {}, memberId: null, lastEvidenceText: '改好了' }).duplicated, false)
})

test('a rework submission with the same summary is not a duplicate', () => {
  const work = { summary: '改好了', proof: { kind: 'command', entry: 'npm test', steps: [{ run: 'node check.mjs' }] } }
  // 返工常常只改证明：结果说明原样，派发和证明都是新的。
  assert.equal(decideWorkerDuplicate({
    work,
    turn: {},
    memberId: 'worker',
    lastEvidenceText: '改好了',
    assignmentId: 'a2',
    lastAssignmentId: 'a1',
    lastProof: { kind: 'command', entry: 'git status' },
  }).duplicated, false)
  // 同一派发但补了新证明，也是另一次交回。
  assert.equal(decideWorkerDuplicate({
    work,
    turn: {},
    memberId: 'worker',
    lastEvidenceText: '改好了',
    assignmentId: 'a1',
    lastAssignmentId: 'a1',
    lastProof: { kind: 'command', entry: 'git status' },
  }).duplicated, false)
  // 同一派发、同一证明才是回放。
  assert.equal(decideWorkerDuplicate({
    work,
    turn: {},
    memberId: 'worker',
    lastEvidenceText: '改好了',
    assignmentId: 'a1',
    lastAssignmentId: 'a1',
    lastProof: work.proof,
  }).duplicated, true)
})
