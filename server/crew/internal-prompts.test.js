import assert from 'node:assert/strict'
import test from 'node:test'
import { INTERNAL_PROMPT_MARKER, isInternalPrompt } from './internal-prompts.js'
import { modeDiscipline } from './prompt-modes.js'
import { studioWorkerPrompt } from './rooms/studio/runtime/prompts.js'

test('the studio worker handoff is marked internal', () => {
  const prompt = studioWorkerPrompt({
    room: {
      id: 'room-test',
      goal: '修复两个函数',
      plan: { done: [] },
      stages: [],
      constraints: [],
      leadMemberId: 'lead',
      members: [
        { id: 'lead', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base' } },
        { id: 'worker', name: '执行者', role: 'worker', roleKind: 'executor', body: { kind: 'base' } },
      ],
      gate: { advice: [] },
      repoPath: '/tmp/room',
    },
    messages: [],
    stage: { title: '实现' },
    index: 0,
    assignee: 'worker',
    readOnly: false,
    seatSkills: [],
    workspace: { candidate: false },
  })
  assert.equal(prompt.includes(INTERNAL_PROMPT_MARKER), true)
  assert.equal(isInternalPrompt(prompt), true)
  // 同伴只写名字，不写 @；这条稳定规则只放在模式纪律里。
  assert.match(modeDiscipline().join('\n'), /不写交给谁、不写 @/)
  assert.doesNotMatch(prompt, /交接那句 @ 按你的角色规则/)
})

test('the executor sees the same contract the verifier judges against', () => {
  const prompt = studioWorkerPrompt({
    room: {
      id: 'room-test',
      goal: '做导出',
      plan: {
        done: ['导出按钮能用'],
        contract: {
          version: 1,
          outcomes: [{ id: 'export', statement: '导出按钮能用', observable: '点击后下载文件' }],
          boundaries: ['不改接口'],
          nonGoals: ['不加批量导出'],
          assumptions: ['浏览器支持下载'],
        },
      },
      stages: [],
      constraints: [],
      members: [],
      repoPath: '/tmp/room',
      worktrees: { worker: '/tmp/worktree' },
    },
    messages: [],
    memberId: 'worker',
    stage: { title: '实现', clauseIds: ['export'] },
    index: 0,
    workspace: {},
  })
  assert.match(prompt, /\[export\] 导出按钮能用/)
  assert.match(prompt, /\.crew\/gate-context\.json/)
  // 完整契约留在先读文件里，prompt 只保留要求摘要和指针。
  assert.doesNotMatch(prompt, /边界：不改接口/)
  assert.doesNotMatch(prompt, /不做：不加批量导出/)
  assert.doesNotMatch(prompt, /前提假设：浏览器支持下载/)
})
