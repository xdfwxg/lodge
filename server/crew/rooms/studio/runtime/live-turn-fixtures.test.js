import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeJudgment } from '../../../../../shared/judgment.js'
import { withAssignments } from '../../../testing/room.js'

// 舞台派发现在要求成员工作文件夹；测试房用真实临时目录，不再靠“没有 worktree”走捷径。
const workspaceRoot = mkdtempSync(join(tmpdir(), 'lodge-stage-workspaces-'))
const workspacePath = id => {
  const path = join(workspaceRoot, id)
  mkdirSync(path, { recursive: true })
  return path
}

// 判定文本的契约在 shared/judgment.js；这里只验证首行锚点的语义。

export const parseVerdict = reply => normalizeJudgment({ type: 'verdict', text: reply }).decision === 'pass'



export const rejectMeta = stage => ({

  pass: false,

  stage,

  judgment: {

    version: 1,

    type: 'verdict',

    decision: 'reject',

    reason: '',

    findings: [],

    actionRequired: '',

    stage,

    evidenceId: null,

    actorId: 'verifier',

    rejectTo: 'planner',

    at: 0,

    source: 'text',

  },

})



export const proofCall = { name: 'Bash', step: { target: 'npm test' } }



export const makeRoom = overrides => ({

  id: 'room-1',

  roomType: 'studio',

  name: 'Room',

  goal: 'ship it',

  state: 'active',

  stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it' }],

  members: [

      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },

      { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Verifier' } },

    ],

  workers: ['executor'],

  verifiers: [],

  usage: {},

  worktrees: {
    executor: workspacePath('executor'),
    verifier: workspacePath('verifier'),
    'executor-2': workspacePath('executor-2'),
  },

  ...overrides,

})



export const fakeStore = room => {

  let current = room

  const messages = []

  const events = []

  return withAssignments({

    readRoom: () => current,

    readRooms: () => [current],

    readMessage: (roomId, id) => messages.find(item => item.id === id) ?? null,

    readMessages: () => messages,

    upsertMessage: message => {

      const index = messages.findIndex(item => item.id === message.id)

      if (index >= 0) messages[index] = message

      return message

    },

    updateRoom: (_roomId, mutate) => {

      const result = mutate(current)

      return result === null ? null : current

    },

    appendMessage: (_roomId, message) => {

      const stored = { id: `m${messages.length + 1}`, ts: Date.now(), ...message }

      messages.push(stored)

      return stored

    },

    appendEvent: (_roomId, type, payload, { idempotencyKey = null } = {}) => {
      if (idempotencyKey !== null && events.some(event => event.idempotencyKey === idempotencyKey)) return null
      const event = { id: `ev${events.length + 1}`, type, payload, idempotencyKey, at: Date.now() }
      events.push(event)
      return event
    },

    readEvents: () => events,

    messages,

    events,

    get current() { return current },

  })

}

