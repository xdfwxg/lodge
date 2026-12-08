import assert from 'node:assert/strict'
import test from 'node:test'
import { taskPackageOf } from '../../../task-package.js'
import { studioWorkerPrompt } from './prompts.js'

const room = {
  id: 'room-1',
  roomType: 'studio',
  goal: '把导出做出来',
  plan: {
    contract: {
      outcomes: [
        {
          id: 'export',
          statement: '导出按钮能用',
          observable: '点导出会下载 CSV',
          covers: ['把导出做出来'],
          acceptance: { kind: 'evidence', examples: [{ input: '点导出', expect: '下载 CSV' }] },
        },
        { id: 'docs', statement: '有一页说明', observable: 'README 能照着做' },
      ],
      boundaries: ['只改导出'],
      nonGoals: ['不做移动端'],
      assumptions: [],
    },
  },
  stages: [{
    title: '实现',
    kind: 'deliverable',
    deliverable: '导出按钮能用',
    clauseIds: ['export'],
    packages: [{ title: '导出', files: ['src/export.js'], clauseIds: ['export'] }],
  }],
  members: [{ id: 'executor', name: '执行官', role: 'worker' }],
  worktrees: { executor: '/tmp/worktree' },
}

test('a worker is told which clauses its package owns and where the proof submission lives', () => {
  const prompt = studioWorkerPrompt({
    room,
    messages: [],
    memberId: 'executor',
    stage: room.stages[0],
    workPackage: room.stages[0].packages[0],
    index: 0,
    workspace: {},
  })
  assert.match(prompt, /你这个包负责的契约要求：\[export\]/)
  // 执行官看不到整段目标；契约里的原话要跟着要求一起到它手里。
  assert.match(prompt, /目标原话：把导出做出来/)
  assert.match(prompt, /lodge_gate_submit_work/)
  assert.match(prompt, /proof 只放进 submit_work/)
  assert.match(prompt, /\.crew\/gate-context\.json/)
  assert.match(prompt, /哪条假设不成立就停下来说明/)
  assert.doesNotMatch(prompt, /"entry"/)
  assert.doesNotMatch(prompt, /契约给的例子/)
  assert.doesNotMatch(prompt, /clause.*step/)
  assert.match(prompt, /clauseIds：export/)
  // 包外还要动的文件有唯一一条路：先申请，不是偷偷改。
  assert.match(prompt, /lodge_gate_request_scope/)
})

test('a platform note reaches the worker even when this is not a rework', () => {
  // 真实现场：被写边界停下后重派，note 只在 rework 分支里出现，执行官看不到“改了什么”，
  // 下一回合只会再撞一次同样的文件。
  const base = {
    room,
    messages: [],
    memberId: 'executor',
    stage: room.stages[0],
    workPackage: room.stages[0].packages[0],
    index: 0,
    workspace: {},
  }
  const retry = studioWorkerPrompt({ ...base, note: '上一回合改了工作包之外的文件被停下：tools/check.mjs。' })
  assert.match(retry, /平台补充：上一回合改了工作包之外的文件被停下：tools\/check\.mjs/)
  assert.doesNotMatch(retry, /说上一轮结果不对/)
  const rework = studioWorkerPrompt({ ...base, rework: true, note: '字号还不对' })
  assert.match(rework, /说上一轮结果不对：字号还不对/)
})

test('a rework brief carries the platform render for a vision-capable executor', () => {
  const seeing = {
    ...room,
    members: [{ id: 'executor', name: '执行官', role: 'worker', body: { capabilities: { images: true } } }],
    previews: [{ stage: 0, path: '/tmp/attachments/render-1.png', name: 'render-1.png' }],
  }
  const prompt = studioWorkerPrompt({
    room: seeing,
    messages: [],
    memberId: 'executor',
    stage: room.stages[0],
    workPackage: room.stages[0].packages[0],
    index: 0,
    rework: true,
    note: '鸟的尾巴还是断的',
  })
  assert.match(prompt, /平台带上了上一次的渲染结果/)
  assert.match(prompt, /<attached-image path="\/tmp\/attachments\/render-1.png" name="render-1.png" \/>/)
  // 看不到图的引擎不拿附件：图给验收员和人看，执行官走文本反馈。
  const blind = studioWorkerPrompt({
    room: { ...seeing, members: [{ id: 'executor', name: '执行官', role: 'worker', body: { capabilities: { images: false } } }] },
    messages: [],
    memberId: 'executor',
    stage: room.stages[0],
    workPackage: room.stages[0].packages[0],
    index: 0,
    rework: true,
    note: '鸟的尾巴还是断的',
  })
  assert.doesNotMatch(blind, /attached-image/)
  const fresh = studioWorkerPrompt({
    room: seeing,
    messages: [],
    memberId: 'executor',
    stage: room.stages[0],
    workPackage: room.stages[0].packages[0],
    index: 0,
  })
  assert.doesNotMatch(fresh, /attached-image/)
})

test('the render tool line follows the room capability facts', () => {
  const base = {
    room,
    messages: [],
    memberId: 'executor',
    stage: room.stages[0],
    workPackage: room.stages[0].packages[0],
    index: 0,
    workspace: {},
  }
  // 明确没有渲染器：不承诺工具。
  assert.doesNotMatch(studioWorkerPrompt({ ...base, room: { ...room, render: null } }), /render_image/)
  // 只有 HTML：只承诺 HTML，不承诺需要渲染器二进制的图片比较。
  const htmlOnly = studioWorkerPrompt({
    ...base,
    room: { ...room, render: { svg: false, html: true, raster: true } },
  })
  assert.match(htmlOnly, /render_image/)
  assert.match(htmlOnly, /HTML/)
  assert.doesNotMatch(htmlOnly, /compare_images/)
  // 有渲染器时，能看图的引擎被教着看图；看不到的只拿像素差异。
  const seeing = studioWorkerPrompt({
    ...base,
    room: {
      ...room,
      members: [{ id: 'executor', name: '执行官', role: 'worker', body: { capabilities: { images: true } } }],
      render: { svg: true, html: true, raster: true },
    },
  })
  assert.match(seeing, /render_image \/ compare_images/)
  assert.match(seeing, /出了 PNG 再用 Read 看/)
  const blind = studioWorkerPrompt({
    ...base,
    room: { ...room, render: { svg: true, html: true, raster: true } },
  })
  assert.match(blind, /render_image/)
  assert.match(blind, /compare_images/)
  assert.doesNotMatch(blind, /出了 PNG 再用 Read 看/)
  // 老房间还没有 render 事实时，能力未知：能看图的教 Read，看不到的只走数字。
  const unknownBlind = studioWorkerPrompt({ ...base, room: { ...room, render: undefined } })
  assert.match(unknownBlind, /render_image/)
  assert.doesNotMatch(unknownBlind, /出了 PNG 再用 Read 看/)
  const unknownSeeing = studioWorkerPrompt({
    ...base,
    room: {
      ...room,
      members: [{ id: 'executor', name: '执行官', role: 'worker', body: { capabilities: { images: true } } }],
      render: undefined,
    },
  })
  assert.match(unknownSeeing, /出了 PNG 再用 Read 看/)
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
        }],
      },
    }],
    memberId: 'executor',
    stage: room.stages[0],
    workPackage: room.stages[0].packages[0],
    index: 0,
    workspace: {},
  })
  assert.match(prompt, /平台上次在这份交付上跑过：node tools\/check\.mjs → 没跑绿（退出码 1）/)
  // 没有实测结果的条目不会凭空多出一行。
  assert.equal((prompt.match(/平台上次在这份交付上跑过/g) ?? []).length, 1)
})

test('a provided task package is rendered instead of re-projecting the room', () => {
  const base = taskPackageOf({
    room,
    messages: [],
    memberId: 'executor',
    stage: room.stages[0],
    workPackage: room.stages[0].packages[0],
    stageIndex: 0,
  })
  const task = {
    ...base,
    goal: '自定义目标',
    stage: {
      ...base.stage,
      title: '自定义阶段',
      deliverable: '自定义交付',
      kind: 'deliverable',
      behavior: 'change',
      clauseIds: ['x'],
    },
    stages: [{
      ...base.stages[0],
      heading: '第 1 步「自定义阶段」',
      title: '自定义阶段',
    }],
    acceptance: [{
      id: 'x',
      statement: '自定义要求',
      observable: '自定义观察',
      acceptance: null,
    }],
    requirements: [{
      id: 'x',
      statement: '自定义要求',
      observable: '自定义观察',
      acceptance: null,
    }],
    contract: { boundaries: ['自定义边界'], nonGoals: [], assumptions: [] },
    workPackage: { title: '自定义包', files: ['custom.js'], clauseIds: ['x'] },
    evidence: {
      proof: { file: 'custom-proof.json', entry: '自定义命令', steps: [], note: '' },
    },
    history: { ...base.history, brief: '自定义历史' },
    inputs: [],
    environment: { workspace: 'executor', tools: [] },
  }
  const prompt = studioWorkerPrompt({
    room,
    messages: [],
    memberId: 'executor',
    stage: room.stages[0],
    workPackage: room.stages[0].packages[0],
    task,
    index: 0,
    workspace: {},
  })
  assert.match(prompt, /自定义阶段/)
  assert.match(prompt, /自定义要求/)
  assert.match(prompt, /自定义包/)
  assert.match(prompt, /自定义历史/)
  assert.doesNotMatch(prompt, /导出按钮能用/)
})

test('an empty contract does not claim gate-context has limits', () => {
  const bare = {
    ...room,
    plan: { contract: { ...room.plan.contract, boundaries: [], nonGoals: [], assumptions: [] } },
  }
  const prompt = studioWorkerPrompt({
    room: bare,
    messages: [],
    memberId: 'executor',
    stage: bare.stages[0],
    workPackage: bare.stages[0].packages[0],
    index: 0,
    workspace: {},
  })
  assert.doesNotMatch(prompt, /边界、非目标和假设在 gate-context/)
})

test('a stage without package clauses still points at the gate context', () => {
  const prompt = studioWorkerPrompt({
    room,
    messages: [],
    memberId: 'executor',
    stage: { title: '实现', kind: 'deliverable', deliverable: '写完' },
    workPackage: { title: '实现', files: ['src/a.js'] },
    index: 0,
    workspace: {},
  })
  assert.doesNotMatch(prompt, /你这个包负责的契约要求/)
  assert.match(prompt, /\.crew\/gate-context\.json/)
  assert.doesNotMatch(prompt, /"entry"/)
})

test('the worker sees the whole round and where this step sits', () => {
  const twoStage = {
    ...room,
    stages: [
      { title: '对齐', kind: 'decision', spine: true, state: 'passed' },
      { ...room.stages[0], state: 'active', dependsOn: [0] },
      { title: '收尾', kind: 'decision', spine: true, state: 'pending' },
    ],
  }
  const prompt = studioWorkerPrompt({
    room: twoStage,
    messages: [],
    memberId: 'executor',
    stage: twoStage.stages[1],
    index: 1,
  })
  assert.match(prompt, /整轮阶段：对齐（已过）；第 1 步「实现」；收尾/)
  assert.match(prompt, /依赖：阶段 1/)
  assert.match(prompt, /后面还有 0 个交付步骤/)
})
