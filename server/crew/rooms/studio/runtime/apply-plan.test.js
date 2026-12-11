import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createPlanApplier } from './apply-plan.js'

const setup = (instances = [
  { id: 'claude', engine: 'claude', name: 'Claude', available: true, models: { default: 'x', options: ['x', 'x2'] }, capabilities: { approvalReview: true, tools: true, contracts: true } },
  { id: 'pi', engine: 'pi', name: 'Pi', available: true, models: { default: 'y', options: ['y'] }, capabilities: { approvalReview: true, tools: true, contracts: true } },
], engineOver = {}) => {
  const room = {
    id: 'room-1',
    roomType: 'studio',
    goal: '把导出按钮做出来',
    name: '导出',
    state: 'active',
    leadMemberId: 'planner',
    members: [{ id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { engine: 'claude', model: 'x' } }],
    stages: [{ title: '目标对齐', kind: 'decision', spine: true, state: 'active' }],
    workRound: { id: 'round-1', status: 'active', plan: null },
    workspace: { provider: 'git' },
    worktrees: {},
    branches: {},
  }
  const messages = []
  const started = []
  const sent = []
  const store = {
    readRoom: () => room,
    updateRoom: (_roomId, mutate) => {
      const result = mutate(room)
      return result === null ? null : room
    },
    updateRound: (_roomId, mutate) => {
      mutate(room.workRound)
      room.stages = room.workRound.stages ?? room.stages
      return room
    },
    appendMessage: (_roomId, message) => { messages.push(message); return message },
    readMessages: () => messages,
    appendEvent: () => {},
  }
  let count = 0
  const memberAdd = {
    add: async (current, body) => {
      const id = `${body.role}-${(count += 1)}`
      // 真实 add 只认引擎：模型取这台引擎自己的默认值。
      const instance = instances.find(item => item.id === body.engine)
      current.members.push({
        id,
        name: body.name === '' ? id : body.name,
        role: body.role,
        roleKind: body.role === 'worker' ? 'executor' : 'verifier',
        body: { engine: body.engine, model: instance?.models?.default ?? '' },
      })
      return { ok: true, body: { memberId: id } }
    },
  }
  const memberRemove = {
    remove: async (current, body) => {
      current.members = current.members.filter(member => member.id !== body.memberId)
      return { ok: true }
    },
  }
  // 真实基座总会交一份能力报告；测试默认给一份全绿的，个别用例再覆盖成“没检查过”。
  const engine = {
    instances: async () => instances,
    readiness: async () => ({ state: 'ok', sandbox: 'on', capabilities: healthyReport(), sandboxBackend: 'seatbelt' }),
    ...engineOver,
  }
  const live = { startStage: async (_room, index) => { started.push(index) } }
  const applier = createPlanApplier({
    store,
    engine,
    live,
    emit: () => {},
    memberAdd,
    memberRemove,
    sendToMember: async (roomId, memberId, text) => { sent.push({ roomId, memberId, text }) },
  })
  return { room, store, messages, started, sent, applier }
}

const proposal = (over = {}) => ({
  proposal: {
    contract: {
      version: 1,
      outcomes: [{ id: 'out', statement: '导出按钮能用', observable: '点导出会下载 CSV' }],
    },
    plan: {
      done: ['能跑'],
      stages: [{ title: '实现', deliverable: '导出按钮能用', clauseIds: ['out'], packages: [{ title: '导出', files: ['src/export.js'], clauseIds: ['out'] }] }],
    },
    crew: {
      executors: [{ engine: 'claude', model: 'x', name: '执行官甲' }],
    },
    ...over,
  },
})

test('a package that omits a file named in the goal is refused before anyone is opened', async () => {
  const ctx = setup()
  ctx.room.goal = '在仓库根目录新建 hello.txt；再写 tools/check.mjs；不要改 package.json。'
  await ctx.applier('room-1', proposal())
  // 包漏了目标点名要写的文件：包就是写边界，先退回去补，别等执行官写完被边界退回。
  // 第一次退回是发给规划师的一句话，不是群里的系统消息。
  const told = ctx.sent.find(item => /既不在工作包里，也没写进 plan\.inputs/.test(item.text ?? ''))
  assert.ok(told)
  assert.match(told.text, /hello\.txt/)
  assert.match(told.text, /tools\/check\.mjs/)
  assert.deepEqual(ctx.room.members.map(member => member.role), ['lead'])
  assert.deepEqual(ctx.started, [])
})

test('the stop message tells the user what happened in plain words, not the plan schema', async () => {
  // 三次都不过就停在等人：房间里的那句话是给用户的，不能带 plan.inputs、工作包这些内部词。
  const ctx = setup()
  ctx.room.goal = '在仓库根目录新建 hello.txt。'
  await ctx.applier('room-1', proposal())
  await ctx.applier('room-1', proposal())
  await ctx.applier('room-1', proposal())
  const notice = ctx.messages.find(message => message.kind === 'system' && /方案还没通过/.test(message.text ?? ''))
  assert.ok(notice)
  assert.match(notice.text, /hello\.txt/)
  assert.doesNotMatch(notice.text, /plan\.inputs|工作包|engine/)
  // 卡片拿到的是同一份人话，分类是“规划师能改”，不给用户一个假的按钮。
  const block = ctx.room.workRound.planBlock
  assert.equal(block.fix, 'planner')
  assert.match(block.plain, /hello\.txt/)
  assert.doesNotMatch(block.plain, /plan\.inputs|工作包/)
  // 规划师拿到的仍是带字段名和修法的技术版。
  assert.ok(ctx.sent.some(item => /plan\.inputs/.test(item.text ?? '')))
})

test('the same rejection reason coming back is marked as repeated', async () => {
  // 用户按了一次“让它再改一版”，同样的原因又回来：再来一轮未必有用，卡片要提示换路子。
  const ctx = setup()
  ctx.room.goal = '在仓库根目录新建 hello.txt。'
  for (let at = 0; at < 3; at += 1) await ctx.applier('room-1', proposal())
  const first = ctx.room.workRound.planBlock
  assert.equal(first.repeated, undefined)
  // 模拟用户回话：问题卡收掉，上一份停因留作对照。
  ctx.room.workRound.lastPlanBlock = first
  ctx.room.workRound.planBlock = null
  ctx.room.workRound.openQuestion = null
  ctx.room.workRound.planRejections = 0
  for (let at = 0; at < 3; at += 1) await ctx.applier('room-1', proposal())
  assert.equal(ctx.room.workRound.planBlock?.repeated, true)
})

test('a machine-level plan failure is classified for the user, not the planner', async () => {
  const ctx = setup()
  const broken = proposal({
    crew: { executors: [{ engine: 'deepseek', model: 'x', name: '执行官' }], verifiers: [] },
  })
  await ctx.applier('room-1', broken)
  await ctx.applier('room-1', broken)
  await ctx.applier('room-1', broken)
  assert.equal(ctx.room.workRound.planBlock?.fix, 'machine')
  assert.match(ctx.room.workRound.planBlock?.plain ?? '', /这台机器/)
})

test('a file that already exists is an input, not a missing deliverable', async () => {
  // 真房：切图目标里点名了原图和检查脚本，两者本来就在仓库里，方案因此被连退两次。
  const dir = mkdtempSync(join(tmpdir(), 'lodge-plan-inputs-'))
  mkdirSync(join(dir, 'assets'), { recursive: true })
  writeFileSync(join(dir, 'assets', 'sheet.png'), 'png')
  mkdirSync(join(dir, 'tools'), { recursive: true })
  writeFileSync(join(dir, 'tools', 'check.mjs'), 'console.log("ok")\n')
  const ctx = setup(undefined, {})
  ctx.room.repoPath = dir
  ctx.room.goal = '把 assets/sheet.png 切成 assets/slice-01.png；原图不要改；检查：node tools/check.mjs'
  await ctx.applier('room-1', proposal({
    plan: {
      done: ['能跑'],
      inputs: ['assets/sheet.png', 'tools/check.mjs'],
      stages: [{
        title: '实现',
        deliverable: '切片都在',
        clauseIds: ['out'],
        packages: [{ title: '切片', files: ['assets/slice-01.png'], clauseIds: ['out'] }],
      }],
    },
  }))
  // 原图和检查脚本是输入，不是产出：归到 inputs 就不再算漏项。
  assert.equal(ctx.sent.some(item => /plan\.inputs/.test(item.text ?? '')), false)
  // 不归类就退回：平台不在文字里猜。
  const unclassified = setup()
  unclassified.room.repoPath = dir
  unclassified.room.goal = ctx.room.goal
  await unclassified.applier('room-1', proposal({
    plan: {
      done: ['能跑'],
      stages: [{
        title: '实现',
        deliverable: '切片都在',
        clauseIds: ['out'],
        packages: [{ title: '切片', files: ['assets/slice-01.png'], clauseIds: ['out'] }],
      }],
    },
  }))
  const told = unclassified.sent.find(item => /既不在工作包里，也没写进 plan\.inputs/.test(item.text ?? ''))
  assert.ok(told)
  assert.match(told.text, /assets\/sheet\.png/)
  // 输入点名了却不存在：退回，别等执行官跑起来才发现。
  const missingInput = setup()
  missingInput.room.repoPath = dir
  missingInput.room.goal = '把图切成三张'
  await missingInput.applier('room-1', proposal({
    plan: {
      done: ['能跑'],
      inputs: ['assets/nope.png', 'tools/check.mjs'],
      stages: [{
        title: '实现',
        deliverable: '切片都在',
        clauseIds: ['out'],
        packages: [{ title: '切片', files: ['assets/slice-01.png'], clauseIds: ['out'] }],
      }],
    },
  }))
  assert.ok(missingInput.sent.some(item => /在仓库里找不到/.test(item.text ?? '')))
  rmSync(dir, { recursive: true, force: true })
})

test('a plan that covers every file named in the goal opens the crew', async () => {
  const ctx = setup()
  ctx.room.goal = '新建 hello.txt；写 tools/check.mjs；交付 lodge-proof.json。'
  // 证明不是工作区文件，不用写进工作包：目标提到它，也不会把方案退回。
  const files = ['hello.txt', 'tools/check.mjs']
  await ctx.applier('room-1', proposal({
    plan: {
      done: ['能跑'],
      stages: [{
        title: '实现',
        deliverable: '两个文件齐备，交付带证明',
        clauseIds: ['out'],
        packages: [{ title: '全部', files, clauseIds: ['out'] }],
      }],
    },
  }))
  assert.equal(ctx.room.members.filter(member => member.role === 'worker').length, 1)
  assert.deepEqual(ctx.started, [1])
})

test('a valid plan opens the crew and starts the first work stage', async () => {
  const ctx = setup()
  await ctx.applier('room-1', proposal())
  assert.deepEqual(ctx.room.members.map(member => member.role).sort(), ['lead', 'verifier', 'worker'])
  assert.equal(ctx.room.workRound.plan.stages.length, 1)
  assert.deepEqual(ctx.room.workRound.plan.stages[0].packages[0].clauseIds, ['out'])
  assert.equal(ctx.room.stages[0].state, 'passed')
  assert.equal(ctx.room.stages[1].state, 'active')
  assert.deepEqual(ctx.started, [1])
  assert.match(ctx.messages.at(-1).text, /队伍已经开好/)
  assert.deepEqual(ctx.sent, [])
  // 开工前的边界卡读的是同一份事实：计划写哪些文件、能读仓库、怎么出网、本机检查过没有。
  assert.deepEqual(ctx.room.workRound.boundary.steps, [{
    index: 0,
    title: '实现',
    files: ['src/export.js'],
  }])
  assert.equal(ctx.room.workRound.boundary.reads, 'repo')
  assert.equal(ctx.room.workRound.boundary.network, 'proxy')
  assert.equal(ctx.room.workRound.boundary.checked, true)
  assert.deepEqual(ctx.room.workRound.boundary.gaps, [])
})

test('an executor without a name is labelled by role, not by its engine', async () => {
  // 引擎是身体，不是成员名：规划师没写名字时，界面仍显示“执行官”，不把 Pi 这类引擎名漏给用户。
  const ctx = setup()
  await ctx.applier('room-1', proposal({ crew: { executors: [{ engine: 'pi' }] } }))
  const executor = ctx.room.members.find(member => member.role === 'worker')
  assert.equal(executor.name, '执行官')
  assert.equal(executor.body.engine, 'pi')
})

test('a human-approval room applies the plan but waits for the person before starting', async () => {
  const ctx = setup()
  ctx.room.approval = 'human'
  await ctx.applier('room-1', proposal())
  assert.deepEqual(ctx.started, [], '合同没批准前不派第一步')
  assert.equal(ctx.room.workRound.contractApproval, 'pending')
  assert.equal(ctx.room.workRound.plan.contract.revision, 1)
})

test('a high-risk contract waits for the person even on an auto room', async () => {
  // 改受保护文件的合同不能平台自己批：脚本/评测房间也一样，人看过才开工。
  const ctx = setup()
  await ctx.applier('room-1', proposal({
    plan: {
      done: ['能跑'],
      stages: [{
        title: '实现',
        deliverable: '依赖更新',
        clauseIds: ['out'],
        packages: [{ title: '全部', files: ['package.json'], clauseIds: ['out'] }],
      }],
    },
  }))
  assert.deepEqual(ctx.started, [], '没批准前不派第一步')
  assert.equal(ctx.room.workRound.contractApproval, 'pending')
  const risk = ctx.messages.find(message => message.meta?.kind === 'contract_risk')
  assert.ok(risk)
  assert.match(risk.text, /受保护文件/)
})

test('an engine that needs its own control plane is swapped by the platform in a model-only room', async () => {
  // 真房教训：规划师点了 Codex CLI，房间是最稳（只连模型），codex 启动要连 chatgpt.com，
  // 回合根本起不来，房间白停两分钟。引擎归平台：换一台能开工的，并说清换了谁。
  const ctx = setup([
    { id: 'pi', engine: 'pi', name: 'Pi', available: true, models: { default: 'y', options: ['y'] }, capabilities: { tools: true, contracts: true } },
    {
      id: 'codex',
      engine: 'codex',
      name: 'Codex CLI',
      available: true,
      models: { default: 'z', options: ['z'] },
      capabilities: { tools: true, contracts: true, controlHosts: ['chatgpt.com', 'ab.chatgpt.com'] },
    },
    { id: 'claude', engine: 'claude', name: 'Claude', available: true, models: { default: 'x', options: ['x'] }, capabilities: { tools: true, contracts: true } },
  ])
  ctx.room.policy = { files: 'confirm', network: 'model', external: 'ask' }
  await ctx.applier('room-1', proposal({
    crew: { executors: [{ engine: 'codex', model: 'z', name: '执行官甲' }] },
  }))
  const executor = ctx.room.members.find(member => member.role === 'worker')
  assert.equal(executor.body.engine, 'pi', '只连模型的房间里换一台不需要自己控制面的引擎')
  assert.deepEqual(ctx.started, [1])
  assert.deepEqual(ctx.room.workRound.boundary.engineSites, [])
  assert.ok(ctx.messages.some(message => /规划师点的 Codex CLI.*只连模型.*改用 Pi/.test(message.text ?? '')))
})

test('an engine control plane is written on the boundary, apart from the work sites', async () => {
  // codex 在标准房里能用；它启动要连的自家服务要写在边界卡上，别让人以为这一步要访问它。
  const ctx = setup([
    { id: 'pi', engine: 'pi', name: 'Pi', available: true, models: { default: 'y', options: ['y'] }, capabilities: { tools: true, contracts: true } },
    {
      id: 'codex',
      engine: 'codex',
      name: 'Codex CLI',
      available: true,
      models: { default: 'z', options: ['z'] },
      capabilities: { tools: true, contracts: true, controlHosts: ['chatgpt.com', 'ab.chatgpt.com'] },
    },
    { id: 'claude', engine: 'claude', name: 'Claude', available: true, models: { default: 'x', options: ['x'] }, capabilities: { tools: true, contracts: true } },
  ])
  await ctx.applier('room-1', proposal({
    crew: { executors: [{ engine: 'codex', model: 'z', name: '执行官甲' }] },
  }))
  const executor = ctx.room.members.find(member => member.role === 'worker')
  assert.equal(executor.body.engine, 'codex')
  assert.deepEqual(ctx.room.workRound.boundary.engineSites, ['chatgpt.com', 'ab.chatgpt.com'])
  assert.ok(ctx.room.workRound.boundary.sites.includes('github.com'))
  assert.ok(!ctx.room.workRound.boundary.sites.includes('chatgpt.com'), '控制面不算干活要去的网站')
})

const healthyReport = () => ({
  backend: 'seatbelt',
  version: 1,
  profiles: { standard: { gaps: [] }, strict: { gaps: [] } },
})

const machineReport = backend => ({
  backend,
  profiles: {
    standard: { gaps: [] },
    strict: {
      gaps: [{
        id: 'strict-read-isolation',
        label: '严格档读隔离',
        hard: true,
        state: 'unsupported',
        reasons: [{ probe: 'homeNoteRead', actual: 'readable', expected: 'denied' }],
      }],
    },
  },
})

test('a descriptive expectation is not mistaken for a shell command', async () => {
  // 期望归规划师：它可以是人话，平台不执行；可执行命令由执行官交回。
  const ctx = setup()
  const plan = proposal()
  plan.proposal.contract.outcomes[0].acceptance = {
    kind: 'evidence',
    examples: [{ input: '字号从 14px 变成 28px', expect: '看到 28px 的标题' }],
  }
  await ctx.applier('room-1', plan)
  assert.deepEqual(ctx.started, [1])
  assert.deepEqual(ctx.sent, [])
})

test('an unsupported executor is registered once before the team is built', async () => {
  const list = [
    { id: 'gemini', engine: 'gemini', name: 'Gemini CLI', state: 'unsupported', available: false, models: { default: 'g', options: ['g'] }, capabilities: {} },
    { id: 'pi', engine: 'pi', name: 'Pi', state: 'available', available: true, models: { default: 'y', options: ['y'] }, capabilities: { tools: true, contracts: true, scope: 'exact' } },
  ]
  const ensured = []
  const ctx = setup(list, {
    ensureEngine: async id => {
      ensured.push(id)
      const item = list.find(entry => entry.id === id)
      item.state = 'available'
      item.available = true
      item.capabilities = { tools: true, contracts: true, scope: 'exact' }
      return { instance: item }
    },
  })
  await ctx.applier('room-1', proposal({ crew: { executors: [{ engine: 'gemini', model: 'g', name: '执行官甲' }] } }))
  assert.deepEqual(ensured, ['gemini'])
  const executor = ctx.room.members.find(member => member.role === 'worker')
  assert.equal(executor.body.engine, 'gemini')
  assert.deepEqual(ctx.started, [1])
})

test('a machine that cannot keep a hard guarantee stops before anyone is opened', async () => {
  const ctx = setup(undefined, {
    readiness: async () => ({ state: 'ok', sandbox: 'on', capabilities: machineReport('seatbelt'), sandboxBackend: 'seatbelt' }),
  })
  await ctx.applier('room-1', proposal())
  // 这是机器的问题，退回给规划师只会再撞一次：只留一条人说得出下文的提示，等修好再继续。
  assert.deepEqual(ctx.room.members.map(member => member.role), ['lead'])
  assert.deepEqual(ctx.started, [])
  assert.deepEqual(ctx.sent, [], '不把机器的问题派给规划师')
  const notice = ctx.messages.find(message => message.kind === 'system' && /硬保证/.test(message.text ?? ''))
  assert.ok(notice, '时间线上要说清是哪条保证')
  assert.match(notice.text, /严格档读隔离/)
  assert.equal(ctx.room.workRound.openQuestion, '这台机器的沙箱保护不完整：修好后再继续。')
  assert.equal(ctx.room.workRound.boundary, undefined, '被拦下的方案不写边界')
})

test('a machine that was never checked stops the plan instead of running blind', async () => {
  const ctx = setup(undefined, {
    readiness: async () => ({ state: 'ok', sandbox: 'on', capabilities: null, sandboxBackend: 'seatbelt' }),
  })
  await ctx.applier('room-1', proposal())
  assert.deepEqual(ctx.room.members.map(member => member.role), ['lead'])
  assert.deepEqual(ctx.started, [])
  assert.deepEqual(ctx.sent, [])
  const notice = ctx.messages.find(message => message.kind === 'system' && /还没检查过/.test(message.text ?? ''))
  assert.ok(notice, '时间线上要说清是没检查过')
  assert.equal(ctx.room.workRound.openQuestion, '这台机器的保护还没检查过：检查完成后在这里回复继续。')
  assert.equal(ctx.room.workRound.boundary, undefined)
})

test('freshness is the base health contract; the plan trusts the report it is handed', async () => {
  // 后端是否相符由基座 health 判（不符时它交 null）。产品不再各判一遍，只消费这份事实。
  const report = { backend: 'mxc', version: 1, profiles: { standard: { gaps: [] }, strict: { gaps: [] } } }
  const ctx = setup(undefined, {
    readiness: async () => ({ state: 'ok', sandbox: 'on', capabilities: report, sandboxBackend: 'seatbelt' }),
  })
  await ctx.applier('room-1', proposal())
  assert.equal(ctx.room.workRound.boundary.checked, true)
  assert.deepEqual(ctx.room.workRound.boundary.gaps, [])
})

test('a writing stage is applied with its deliverable, not a check', async () => {
  const ctx = setup()
  await ctx.applier('room-1', proposal({
    plan: {
      done: ['设定自洽'],
      stages: [{
        title: '世界与骨架',
        deliverable: '设定、境界和六卷大纲',
        clauseIds: ['out'],
        packages: [{ title: '设定与大纲', files: ['OUTLINE.md'], clauseIds: ['out'] }],
      }],
    },
  }))
  assert.equal(ctx.room.workRound.plan.stages.length, 1)
  assert.equal(ctx.room.workRound.plan.stages[0].deliverable, '设定、境界和六卷大纲')
  assert.equal(ctx.room.stages[1].state, 'active')
  assert.deepEqual(ctx.started, [1])
  assert.deepEqual(ctx.sent, [])
})

test('a normal step gets one verifier, even if the proposal asked for two', async () => {
  const ctx = setup()
  await ctx.applier('room-1', proposal({
    crew: {
      executors: [{ engine: 'claude', model: 'x', name: '执行官甲' }],
      verifiers: [
        { engine: 'pi', model: 'y', name: '验收员甲' },
        { engine: 'pi', model: 'y', name: '验收员乙' },
      ],
    },
  }))
  const verifiers = ctx.room.members.filter(member => member.role === 'verifier')
  assert.equal(verifiers.length, 1)
  assert.equal(verifiers[0].body.engine, 'pi')
  assert.deepEqual(ctx.started, [1])
})

test('the platform picks a verifier from a different vendor than the executor', async () => {
  const ctx = setup()
  await ctx.applier('room-1', proposal())
  const verifier = ctx.room.members.find(member => member.role === 'verifier')
  assert.equal(verifier.body.engine, 'pi')
  assert.deepEqual(ctx.started, [1])
})

test('two independent packages need two executors', async () => {
  const ctx = setup()
  await ctx.applier('room-1', proposal({
    plan: {
      done: ['能跑'],
      stages: [{
        title: '实现',
        deliverable: '两块都完成',
        clauseIds: ['out'],
        packages: [{ title: '甲', files: ['a.js'], clauseIds: ['out'] }, { title: '乙', files: ['b.js'], clauseIds: ['out'] }],
      }],
    },
  }))
  assert.equal(ctx.room.members.length, 1)
  assert.match(ctx.sent.at(-1).text, /需要 2 位执行官/)
  assert.deepEqual(ctx.started, [])
})

test('a machine with one model may still deliver, marked as self-review', async () => {
  const ctx = setup([
    { id: 'claude', engine: 'claude', available: true, name: 'Claude', models: { default: 'x', options: ['x'] }, capabilities: { approvalReview: true, tools: true, contracts: true } },
  ])
  await ctx.applier('room-1', proposal({
    crew: {
      executors: [{ engine: 'claude', model: 'x', name: '执行官甲' }],
      verifiers: [{ engine: 'claude', model: 'x', name: '验收员' }],
    },
  }))
  assert.equal(ctx.room.members.length, 3)
  assert.ok(ctx.messages.some(message => /同源复核/.test(message.text ?? '')))
  assert.deepEqual(ctx.started, [1])
})

test('the same plan is not applied twice', async () => {
  const ctx = setup()
  await ctx.applier('room-1', proposal())
  const before = ctx.room.members.length
  await ctx.applier('room-1', proposal())
  assert.equal(ctx.room.members.length, before)
  assert.deepEqual(ctx.started, [1])
})

test('a parallel plan writes orchestration through the round instead of the room', async () => {
  const ctx = setup([
    { id: 'claude', engine: 'claude', available: true, name: 'Claude', models: { default: 'x', options: ['x', 'x2'] }, capabilities: { approvalReview: true, tools: true, contracts: true } },
    { id: 'pi', engine: 'pi', available: true, name: 'Pi', models: { default: 'y', options: ['y'] }, capabilities: { approvalReview: true, tools: true, contracts: true } },
    { id: 'kimi', engine: 'kimi', available: true, name: 'Kimi', models: { default: 'z', options: ['z'] }, capabilities: { approvalReview: true, tools: true, contracts: true } },
  ])
  await ctx.applier('room-1', proposal({
    plan: {
      done: ['两块都完成'],
      stages: [{
        title: '实现',
        deliverable: '两块都完成',
        clauseIds: ['out'],
        packages: [
          { title: '导出', files: ['src/export.js'], clauseIds: ['out'] },
          { title: '导入', files: ['src/import.js'], clauseIds: ['out'] },
        ],
      }],
    },
    crew: {
      executors: [
        { engine: 'claude', model: 'x', name: '执行官甲' },
        { engine: 'claude', model: 'x2', name: '执行官乙' },
      ],
      verifiers: [
        { engine: 'pi', model: 'y', name: '验收员甲' },
        { engine: 'kimi', model: 'z', name: '验收员乙' },
      ],
    },
  }))
  assert.equal(ctx.room.workRound.orchestration, 'parallel')
  assert.deepEqual(ctx.started, [1])
})

test('a high-risk stage gets two verifiers from different vendors', async () => {
  const ctx = setup([
    { id: 'claude', engine: 'claude', available: true, name: 'Claude', models: { default: 'x', options: ['x', 'x2'] }, capabilities: { approvalReview: true, tools: true, contracts: true } },
    { id: 'pi', engine: 'pi', available: true, name: 'Pi', models: { default: 'y', options: ['y'] }, capabilities: { approvalReview: true, tools: true, contracts: true } },
    { id: 'kimi', engine: 'kimi', available: true, name: 'Kimi', models: { default: 'z', options: ['z'] }, capabilities: { approvalReview: true, tools: true, contracts: true } },
  ])
  await ctx.applier('room-1', proposal({
    plan: {
      done: ['依赖更新'],
      stages: [{ title: '升级依赖', deliverable: '锁文件已更新', clauseIds: ['out'], packages: [{ title: '升级', files: ['package.json'], clauseIds: ['out'] }] }],
    },
  }))
  const verifiers = ctx.room.members.filter(member => member.role === 'verifier')
  assert.equal(verifiers.length, 2)
  assert.notEqual(verifiers[0].body.engine, verifiers[1].body.engine)
  // 改受保护文件是高风险合同：等人看过才开工。
  assert.equal(ctx.room.workRound.contractApproval, 'pending')
  assert.deepEqual(ctx.started, [])
})

test('a high-risk stage on a single-vendor machine is labelled self-review', async () => {
  const ctx = setup([
    { id: 'claude', engine: 'claude', available: true, name: 'Claude', models: { default: 'x', options: ['x'] }, capabilities: { approvalReview: true, tools: true, contracts: true } },
  ])
  await ctx.applier('room-1', proposal({
    plan: {
      done: ['依赖更新'],
      stages: [{ title: '升级依赖', deliverable: '锁文件已更新', clauseIds: ['out'], packages: [{ title: '升级', files: ['package.json'], clauseIds: ['out'] }] }],
    },
  }))
  assert.equal(ctx.room.stages[1].state, 'active')
  assert.equal(ctx.room.members.filter(member => member.role === 'verifier').length, 1)
  assert.ok(ctx.messages.some(message => /高风险/.test(message.text ?? '') && /现有成员/.test(message.text ?? '')))
  assert.ok(ctx.messages.some(message => /同源复核/.test(message.text ?? '')))
})

test('a stage starts without any probe record', async () => {
  // 接入即胜任：没有“测过”的记录不拦派活，也不降级——按结构开人，照常开工。
  const ctx = setup()
  await ctx.applier('room-1', proposal({
    plan: {
      done: ['导出可用'],
      stages: [{ title: '实现', deliverable: '导出可用', clauseIds: ['out'], packages: [{ title: '导出', files: ['src/export.js'], clauseIds: ['out'] }] }],
    },
  }))
  assert.deepEqual(ctx.started, [1])
  assert.equal(ctx.room.members.filter(member => member.role === 'verifier').length, 1)
  assert.equal(ctx.room.workRound.planRejections ?? 0, 0)
})

test('rejected plans count toward the retry limit on the round', async () => {
  const ctx = setup()
  await ctx.applier('room-1', { error: '方案的格式不对' })
  await ctx.applier('room-1', { error: '方案的格式不对' })
  assert.equal(ctx.room.workRound.planRejections, 2)
  assert.equal(ctx.room.workRound.openQuestion, undefined, '前两次只是教它改，不拦人')
  await ctx.applier('room-1', { error: '方案的格式不对' })
  assert.equal(ctx.room.workRound.planRejections, 3)
  // 三次都不过就停在等人：必须有一张看得见、回得了的问题卡，而不是一句没人接得住的系统话。
  // openQuestion 是轮次字段：写进 workRound，再由房间投影读出来。
  assert.equal(ctx.room.workRound.openQuestion, '方案还没通过：告诉规划师怎么改。')
})

test('an unknown engine is refused with the engines this machine actually has', async () => {
  // 真房教训：只说“找不到引擎 deepseek”，规划师下一版还会犯同一个错，最后房间停在等人。
  const ctx = setup()
  await ctx.applier('room-1', proposal({
    crew: {
      executors: [{ engine: 'deepseek', model: 'deepseek-flash', name: '执行官甲' }],
      verifiers: [{ engine: 'pi', model: 'y', name: '验收员' }],
    },
  }))
  assert.equal(ctx.room.members.length, 1)
  assert.deepEqual(ctx.started, [])
  const told = ctx.sent.at(-1).text
  assert.match(told, /找不到引擎 deepseek/)
  assert.match(told, /这台机器上能用的是/)
  assert.match(told, /pi/)
  assert.match(told, /claude/)
  assert.match(told, /engine 只填引擎名/)
})

test('a model the planner writes is ignored; the engine uses its own default', async () => {
  // 模型是引擎自己的身体：规划师写什么模型都不该进入产品，也不该让它写错后返工。
  const ctx = setup([
    { id: 'pi', engine: 'pi', available: true, name: 'Pi', models: { default: 'deepseek/deepseek-flash', options: [{ id: 'deepseek/deepseek-flash' }] }, capabilities: { approvalReview: true, tools: true, contracts: true } },
  ])
  await ctx.applier('room-1', proposal({
    crew: {
      executors: [{ engine: 'pi', model: 'pi/claude-sonnet-4-5', name: '执行官甲' }],
      verifiers: [{ engine: 'pi', model: 'deepseek/deepseek-flash', name: '验收员' }],
    },
  }))
  // 队伍照常开出来；成员记的是引擎自己的默认模型，不是规划师写的那串。
  assert.equal(ctx.room.members.length, 3)
  const executor = ctx.room.members.find(member => member.roleKind === 'executor' || member.role === 'worker')
  assert.equal(executor.body.engine, 'pi')
  assert.equal(executor.body.model, 'deepseek/deepseek-flash')
})

test('a made-up engine name is refused with the engines this machine has, even on a single-engine machine', async () => {
  // 真房教训：规划师写 google/gemini、OpenAI 这类这台机器没有的名字，退回三次后房间只能停下。
  // 只有一台引擎时没有选择，直接改对并说清楚。
  const ctx = setup([
    { id: 'pi', engine: 'pi', name: 'Pi', available: true, models: { default: 'deepseek/deepseek-flash', options: [{ id: 'deepseek/deepseek-flash' }] }, capabilities: { approvalReview: true, tools: true, contracts: true } },
  ])
  await ctx.applier('room-1', proposal({
    crew: {
      executors: [{ engine: 'openai', model: 'gpt-5', name: '执行官甲' }],
      verifiers: [{ engine: 'google', model: 'gemini-2.5-pro', name: '验收员' }],
    },
  }))
  // 只有一台引擎也不代改：引擎是规划的选择，退回并列出可用的那一台。
  assert.deepEqual(ctx.started, [])
  const told = ctx.sent.at(-1).text
  assert.match(told, /找不到引擎 openai/)
  assert.match(told, /这台机器上能用的是 pi/)
})

test('two concurrent plan submissions open the crew once', async () => {
  const ctx = setup()
  await Promise.all([
    ctx.applier('room-1', proposal()),
    ctx.applier('room-1', proposal()),
  ])
  assert.equal(ctx.room.members.length, 3)
  assert.deepEqual(ctx.started, [1])
})


test('a second plan in the same round is refused out loud, not dropped', async () => {
  const ctx = setup()
  // 这一轮已经有方案：再提交一版不该沉默。
  ctx.room.workRound.plan = { stages: [{ title: '已有方案' }] }
  await ctx.applier('room-1', { proposal: {} })
  assert.equal(ctx.messages.filter(message => String(message.text ?? '').includes('这一轮的方案已经定过')).length, 1)
  assert.equal(ctx.sent.length, 1)
  // 同一轮不重复刷屏。
  await ctx.applier('room-1', { proposal: {} })
  assert.equal(ctx.messages.filter(message => String(message.text ?? '').includes('这一轮的方案已经定过')).length, 1)
  assert.equal(ctx.sent.length, 1)
})

test('an engine written as its CLI name is recognised from the machine, not guessed', async () => {
  // 规划师常写 claude-code / pi-cli：按这台机器的实例清单前缀归一化；对不上仍然是退回。
  const ctx = setup([
    { id: 'claude', engine: 'claude', name: 'Claude', available: true, authenticated: true, models: { source: 'cli', default: '' }, capabilities: { tools: true, contracts: true } },
  ])
  await ctx.applier('room-1', proposal({
    crew: {
      executors: [{ engine: 'claude-code', name: '执行官甲' }],
      verifiers: [{ engine: 'claude', name: '验收员' }],
    },
  }))
  assert.equal(ctx.room.members.some(member => member.body?.engine === 'claude'), true)
})

test('a failed plan commit takes the new members back with it', async () => {
  const ctx = setup()
  const updateRound = ctx.store.updateRound
  let failed = false
  ctx.store.updateRound = (id, mutate) => {
    // 成员已经开出来、计划还没落库：这一次写失败不能留下“有人没计划”的半间房。
    if (!failed && ctx.room.members.length > 2) {
      failed = true
      throw new Error('round write failed')
    }
    return updateRound(id, mutate)
  }
  await ctx.applier('room-1', proposal())
  assert.equal(failed, true)
  assert.deepEqual(ctx.room.members.map(member => member.role), ['lead'])
  assert.equal(ctx.room.workRound.plan, null)
  // 这一版按退回处理：规划师会收到一次带原因的提醒，房间不留下半支队伍。
  assert.equal(ctx.room.workRound.planRejections, 1)
})

test('a plan does not land over a question the person still has to answer', async () => {
  const ctx = setup()
  ctx.room.openQuestion = '你要导出成 CSV 还是 Excel？'
  await ctx.applier('room-1', proposal())
  assert.equal(ctx.room.workRound.plan, null)
  assert.equal(ctx.room.members.length, 1)
  assert.ok(ctx.messages.some(message => /先回答/.test(message.text ?? '')))
})
