import assert from 'node:assert/strict'
import test from 'node:test'
import { studioWorkerPrompt } from './prompts.js'

const room = {
  id: 'room-1',
  goal: '把导出做出来',
  plan: {
    contract: {
      outcomes: [
        { id: 'export', statement: '导出按钮能用', observable: '点导出会下载 CSV' },
        { id: 'docs', statement: '有一页说明', observable: 'README 能照着做' },
      ],
      boundaries: ['只改导出'],
      nonGoals: ['不做移动端'],
      assumptions: [],
    },
  },
  stages: [{
    title: '实现',
    deliverable: '导出按钮能用',
    clauseIds: ['export'],
    packages: [{ title: '导出', files: ['src/export.js'], clauseIds: ['export'] }],
  }],
  members: [{ id: 'executor', name: '执行官', role: 'worker' }],
  worktrees: { executor: '/tmp/worktree' },
}

test('a worker is told which clauses its package owns, but the proof is just a command', () => {
  const prompt = studioWorkerPrompt({
    room,
    messages: [],
    memberId: 'executor',
    stage: room.stages[0],
    workPackage: room.stages[0].packages[0],
    proofFile: 'lodge-proof.json',
    index: 0,
    workspace: {},
  })
  assert.match(prompt, /你这个包负责的契约要求：\[export\]/)
  assert.match(prompt, /"entry":"一条能重跑的命令"/)
  assert.match(prompt, /证明只说明交付能重跑/)
  assert.doesNotMatch(prompt, /clause.*step/)
  assert.match(prompt, /clauseIds：export/)
})

test('a rework brief carries what the platform measured on this delivery', () => {
  // 真房：执行官被派回去时只拿到一句退回理由，不知道平台在交付上跑过什么。
  // 平台手里的实测结果按契约条目带回去，执行官照着复现，不用猜。
  const prompt = studioWorkerPrompt({
    room,
    messages: [{
      id: 'v1',
      kind: 'verdict',
      meta: {
        stage: 0,
        pass: false,
        acceptanceChecks: [{
          id: 'export',
          command: 'node tools/check.mjs',
          status: 'failed',
          exit: 1,
          exampleProbe: {
            status: 'mismatched',
            failures: [{ input: 'node export.mjs --help', expect: 'CSV', actual: 'JSON' }],
          },
        }],
      },
    }],
    memberId: 'executor',
    stage: room.stages[0],
    workPackage: room.stages[0].packages[0],
    proofFile: 'lodge-proof.json',
    index: 0,
    workspace: {},
  })
  assert.match(prompt, /平台上次在这份交付上跑过：node tools\/check\.mjs → 没跑绿（退出码 1）/)
  assert.match(prompt, /例子没对上：node export\.mjs --help → 期望「CSV」，实际「JSON」/)
  // 没有实测结果的条目不会凭空多出一行。
  assert.equal((prompt.match(/平台上次在这份交付上跑过/g) ?? []).length, 1)
})

test('a stage without package clauses keeps the entry-only prompt', () => {
  const prompt = studioWorkerPrompt({
    room,
    messages: [],
    memberId: 'executor',
    stage: { title: '实现', deliverable: '写完' },
    workPackage: { title: '实现', files: ['src/a.js'] },
    proofFile: 'lodge-proof.json',
    index: 0,
    workspace: {},
  })
  assert.doesNotMatch(prompt, /你这个包负责的契约要求/)
  assert.match(prompt, /"entry":"一条能重跑的命令"/)
})
