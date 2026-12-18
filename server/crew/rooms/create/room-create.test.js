import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createCrewPorts } from '../../crew-ports.js'
import { createRealRoom } from './create.js'
import { createStore } from '../../store.js'
import { skillsForRole } from '../../../../shared/role-toolbox.js'

const temp = prefix => mkdtempSync(join(tmpdir(), prefix))

const gitRepo = () => {
  const repo = temp('lodge-resume-repo-')
  execFileSync('git', ['init', '-q'], { cwd: repo })
  writeFileSync(join(repo, 'README.md'), '# demo\n')
  execFileSync('git', ['add', 'README.md'], { cwd: repo })
  execFileSync('git', ['-c', 'user.name=Lodge', '-c', 'user.email=lodge@localhost', 'commit', '-q', '-m', 'init'], { cwd: repo })
  return repo
}

const completedRoom = dataDir => {
  const store = createStore({ dataDir })
  const archive = join(dataDir, 'rooms', 'room-complete-test')
  const room = {
    id: 'room-complete-test',
    kind: 'room',
    name: '上一轮交付',
    goal: '加一个导出按钮',
    state: 'complete',
    stages: [{ title: '实现', kind: 'deliverable', state: 'passed' }],
    constraints: [],
    workers: ['executor'],
    verifiers: [],
    repoPath: archive,
    demo: false,
    live: false,
    usage: {},
    version: 1,
  }
  store.writeRoom(room)
  store.appendMessage(room.id, { kind: 'system', text: '上一轮完成' })
  return { store, room }
}

const fakeEngine = ({ available = ['claude', 'pi', 'deepseek'] } = {}) => {
  const seatNames = []
  const deleted = []
  const seatSettings = []
  const skillAssignments = []
  return {
    seatNames,
    seatSettings,
    skillAssignments,
    capabilities: () => ({ provisioning: true, mentions: true, mcp: false }),
    health: async () => ({ ok: true, networkModes: ['proxy', 'model', 'none'] }),
    createMemberBot: async ({ name, engine, model, ...settings }) => {
      seatNames.push(name)
      seatSettings.push({ name, ...settings })
      const actual = engine !== undefined && available.includes(engine) ? engine : available[0]
      const actualModel = actual === engine && model !== undefined
        ? model
        : (actual === 'claude' ? 'claude-sonnet-5' : '')
      return { id: `member-${name}`, name, engine: actual, model: actualModel }
    },
    setBotSkills: async (botId, skills) => {
      skillAssignments.push({ botId, skills })
      return { assignedSkills: skills }
    },
    createRoom: async ({ name }) => ({ id: `room-${name}`, sessionRef: `thread-${name}` }),
    deleted,
    deleteRoom: async id => { deleted.push(id) },
    deleteMemberBot: async id => { deleted.push(id) },
    updateRoomMembers: async () => {},
  }
}

// 房型引擎会用的 live 方法都在这里实现；缺一个就会在建房时炸成一条“服务错误”。
const fakeLive = () => ({
  attach: async () => {},
  startStage: async () => {},
  startChat: async () => {},
  sendToMember: async () => ({ messageId: null }),
})

const run = (store, body, engine = fakeEngine(), workspace = null, parentRoom = null, ports = null, intoRoom = null) => createRealRoom({
  store,
  engine,
  live: fakeLive(),
  emit: () => {},
  body,
  workspace,
  ports: ports ?? createCrewPorts(),
  parentRoom,
  intoRoom,
})

test('room creation waits for role skill packs to be installed', async () => {
  const store = createStore({ dataDir: temp('lodge-skill-gate-data-') })
  let ensured = 0
  const failPorts = { ...createCrewPorts(), skillPacks: { ensure: async () => { ensured += 1; return false } } }
  const blocked = await run(store, { goal: '做事', roomType: 'studio', verify: 'manual' }, fakeEngine(), null, null, failPorts)
  assert.equal(blocked.ok, false)
  assert.equal(ensured, 1)
  assert.match(blocked.error, /技能包/)

  const okPorts = { ...createCrewPorts(), skillPacks: { ensure: async () => { ensured += 1; return true } } }
  const built = await run(store, { goal: '做事', roomType: 'studio', verify: 'manual' }, fakeEngine(), null, null, okPorts)
  assert.equal(built.ok, true, built.error)
  assert.equal(ensured, 2)
})

test('a studio room still builds when the base sandbox is off', async () => {
  // 沙箱是平台自己的隔离层，不能挡住产品使用；关掉时照常建房，引擎跑自己的边界。
  const store = createStore({ dataDir: temp('lodge-sandbox-off-data-') })
  const engine = {
    ...fakeEngine(),
    readiness: async () => ({ state: 'ok', sandbox: 'off', skillsLibrary: true }),
  }
  const result = await run(store, { goal: '做事', roomType: 'studio', verify: 'manual' }, engine)
  assert.equal(result.ok, true, result.error)
})

test('a machine visual plan builds a room with a verifier that cannot see images', async () => {
  const store = createStore({ dataDir: temp('lodge-vision-gate-data-') })
  const engine = fakeEngine()
  engine.instances = async () => [{
    id: 'claude',
    engine: 'claude',
    available: true,
    models: { default: 'x', options: ['x'] },
    capabilities: { approvalReview: true, tools: true, contracts: true, images: false, imagesChecked: true, scope: 'exact' },
  }]
  // 机器的客观视觉检查（空白/纯色、尺寸）不靠验收员的眼睛；视觉好不好看由人看。
  const result = await run(store, {
    goal: '把鸟图修好',
    roomType: 'studio',
    verify: 'manual',
    repoPath: gitRepo(),
    members: [{ role: 'lead', name: '规划' }, { role: 'worker', name: '执行' }, { role: 'verifier', name: '验收' }],
    plan: {
      contract: {
        outcomes: [{
          id: 'out',
          statement: '鸟图修好了',
          observable: '鸟是完整的',
          acceptance: { kind: 'evidence', visual: true, examples: [{ input: '看 assets/bird.png', expect: '鸟是完整的' }] },
        }],
        boundaries: ['只改鸟图'],
        nonGoals: ['不改其他文件'],
      },
      stages: [{
        title: '修图',
        deliverable: '鸟图完整',
        clauseIds: ['out'],
        packages: [{ title: '修图', files: ['assets/bird.png'], clauseIds: ['out'] }],
      }],
    },
  }, engine)
  assert.equal(result.ok, true, result.error)
  assert.equal(result.body.room.members.filter(member => member.roleKind === 'verifier').length, 1)
})

test('a machine visual room keeps both named verifiers', async () => {
  const store = createStore({ dataDir: temp('lodge-vision-pair-data-') })
  const engine = fakeEngine()
  engine.instances = async () => [{
    id: 'claude',
    engine: 'claude',
    available: true,
    models: { default: 'x', options: ['x'] },
    capabilities: { approvalReview: true, tools: true, contracts: true, images: true, imagesChecked: true, scope: 'exact' },
  }, {
    id: 'pi',
    engine: 'pi',
    available: true,
    models: { default: 'y', options: ['y'] },
    capabilities: { approvalReview: true, tools: true, contracts: true, images: false, imagesChecked: true, scope: 'exact' },
  }]
  const result = await run(store, {
    goal: '把鸟图修好',
    roomType: 'studio',
    verify: 'manual',
    repoPath: gitRepo(),
    members: [
      { role: 'lead', name: '规划' },
      { role: 'worker', name: '执行' },
      { role: 'verifier', name: '验收甲', engine: 'pi' },
      { role: 'verifier', name: '验收乙', engine: 'claude' },
    ],
    plan: {
      contract: {
        outcomes: [{
          id: 'out',
          statement: '鸟图修好了',
          observable: '鸟是完整的',
          acceptance: { kind: 'evidence', visual: true, examples: [{ input: '看 assets/bird.png', expect: '鸟是完整的' }] },
        }],
        boundaries: ['只改鸟图'],
        nonGoals: ['不改其他文件'],
      },
      stages: [{
        title: '修图',
        deliverable: '鸟图完整',
        clauseIds: ['out'],
        packages: [{ title: '修图', files: ['assets/bird.png'], clauseIds: ['out'] }],
      }],
    },
  }, engine)
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(
    result.body.room.members.filter(member => member.roleKind === 'verifier').map(member => member.name),
    ['验收甲', '验收乙'],
  )
})

test('a visual input room does not start with a blind executor', async () => {
  const store = createStore({ dataDir: temp('lodge-worker-vision-data-') })
  const engine = fakeEngine()
  engine.instances = async () => [{
    id: 'pi',
    engine: 'pi',
    available: true,
    models: { default: 'y', options: ['y'] },
    capabilities: { approvalReview: true, tools: true, contracts: true, images: false, imagesChecked: true, scope: 'exact' },
  }]
  await assert.rejects(() => run(store, {
    goal: '<attached-image path="/base/a.png" name="a.png" /> 修一下',
    roomType: 'studio',
    verify: 'manual',
    repoPath: gitRepo(),
    members: [
      { role: 'lead', name: '规划' },
      { role: 'worker', name: '执行', engine: 'pi' },
      { role: 'verifier', name: '验收' },
    ],
  }, engine), /看不到图/)
})

test('creation fails closed when the runtime cannot wake members with @', async () => {
  const store = createStore({ dataDir: temp('lodge-mentions-data-') })
  const engine = fakeEngine()
  engine.capabilities = () => ({ provisioning: true, mentions: false, mcp: false })
  const result = await run(store, {
    goal: '验证 mentions 门禁',
    verify: 'manual',
    members: [{ role: 'lead', name: '规划' }, { role: 'worker', name: '执行' }, { role: 'verifier', name: '验收' }],
  }, engine)
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'conflict')
  assert.match(result.error, /@ 唤醒/)
})

test('a custom room name is kept while the stage title follows the goal', async () => {
  const { store } = completedRoom(temp('lodge-name-data-'))
  const engine = fakeEngine()
  const result = await run(store, {
    goal: '加一个导出按钮',
    name: '导出交付',
    verify: 'manual',
    members: [{ role: 'lead', name: '规划' }, { role: 'worker', name: '执行' }, { role: 'verifier', name: '验收' }],
  }, engine)
  assert.equal(result.ok, true)
  const room = result.body.room
  assert.equal(room.name, '导出交付')
  assert.equal(room.goal, '加一个导出按钮')
  assert.equal(room.stages.some(stage => stage.title === '加一个导出按钮'), true)
  // 房间名就是基座成员名；id 才是稳定身份，不再生成 Lead/Worker 这类隐藏名。
  assert.deepEqual(engine.seatNames.filter(name => !name.startsWith('影子评审')).sort(), ['执行', '规划', '验收'].sort())
  assert.deepEqual(room.members.map(member => member.name).sort(), ['执行', '规划', '验收'].sort())
})

test('a studio starts with the planner alone and only the alignment stage', async () => {
  const { store } = completedRoom(temp('lodge-bootstrap-data-'))
  const engine = fakeEngine()
  const result = await run(store, { goal: '把启动说明写清楚', verify: 'manual' }, engine)
  assert.equal(result.ok, true)
  const room = result.body.room
  assert.deepEqual(room.members.map(member => member.role), ['lead'])
  assert.deepEqual(room.stages.map(stage => stage.title), ['目标对齐'])
  assert.equal(room.stages[0].state, 'active')
  // 执行和验收等规划师组队后再开通，建房时不建多余的 bot。
  assert.deepEqual(engine.seatNames.filter(name => !name.startsWith('影子评审')), ['规划师'])
})

test('a new studio applies its room policy to the member bodies', async () => {
  const { store } = completedRoom(temp('lodge-policy-data-'))
  const engine = fakeEngine()
  // “只连模型”要看基座声明的工具面粒度，不再按引擎名字猜。
  engine.instances = async () => [{
    id: 'pi',
    engine: 'pi',
    available: true,
    models: { default: 'pi/x', options: [] },
    capabilities: { approvalReview: true, tools: true, contracts: true, scope: 'exact' },
  }]
  const result = await run(store, {
    goal: '把启动说明写清楚',
    verify: 'manual',
    members: [{ role: 'lead', name: '规划师', engine: 'pi' }],
    policy: { files: 'confirm', network: 'model', external: 'ask' },
  }, engine)
  assert.equal(result.ok, true)
  assert.equal(result.body.room.policy.network, 'model')
  const lead = engine.seatSettings.find(item => item.name === '规划师')
  assert.equal(lead.lease.approval, 'ask')
  assert.equal(lead.lease.network, 'model')
})

test('a new studio picks bodies by itself and keeps review cross-vendor', async () => {
  const { store } = completedRoom(temp('lodge-auto-bodies-'))
  const engine = fakeEngine({ available: ['pi', 'claude'] })
  engine.instances = async () => [
    { id: 'pi', engine: 'pi', state: 'available', available: true, models: { default: 'pi/x', options: [] }, capabilities: { approvalReview: true, tools: true, contracts: true, scope: 'exact' } },
    { id: 'claude', engine: 'claude', state: 'available', available: true, models: { default: 'claude/y', options: [] }, capabilities: { approvalReview: true, tools: true, contracts: true, scope: 'exact' } },
  ]
  // 用户没有点名引擎：平台自己选，执行官和验收员落到不同厂商。
  const result = await run(store, {
    goal: '把启动说明写清楚',
    verify: 'manual',
    members: [{ role: 'lead', name: '规划' }, { role: 'worker', name: '执行' }, { role: 'verifier', name: '验收' }],
  }, engine)
  assert.equal(result.ok, true)
  const bodyOf = role => result.body.room.members.find(member => member.role === role)?.body?.engine
  assert.ok(bodyOf('worker'), '执行官自动选到一台引擎')
  assert.ok(bodyOf('verifier'), '验收员自动选到一台引擎')
  assert.notEqual(bodyOf('worker'), bodyOf('verifier'), '没人点名时复核仍是跨厂商')
})

test('creation checks an unchecked engine before choosing bodies', async () => {
  const { store } = completedRoom(temp('lodge-instances-need-'))
  const engine = fakeEngine({ available: ['pi'] })
  const calls = []
  const unknown = { id: 'pi', engine: 'pi', state: 'unknown', available: false, reason: '还没有检查过这台引擎', models: { default: 'pi/x', options: [] }, capabilities: {} }
  const known = { id: 'pi', engine: 'pi', state: 'available', available: true, models: { default: 'pi/x', options: [] }, capabilities: { approvalReview: true, tools: true, contracts: true, scope: 'exact' } }
  engine.instances = async () => [unknown]
  engine.probe = async kinds => {
    calls.push(kinds)
    return [known]
  }
  const result = await run(store, {
    goal: '把启动说明写清楚',
    verify: 'manual',
    members: [{ role: 'lead', name: '规划' }, { role: 'worker', name: '执行' }, { role: 'verifier', name: '验收' }],
  }, engine)
  assert.equal(result.ok, true)
  assert.deepEqual(calls, [['pi']], '建房是真实需要：检查一次再选身体')
})

test('every seat declares whether its work copy is writable', async () => {
  const { store } = completedRoom(temp('lodge-workcopy-data-'))
  const engine = fakeEngine()
  const result = await run(store, {
    goal: '把启动说明写清楚',
    verify: 'manual',
    members: [{ role: 'lead', name: '规划' }, { role: 'worker', name: '执行' }, { role: 'verifier', name: '验收' }],
  }, engine)
  assert.equal(result.ok, true)
  const seat = name => engine.seatSettings.find(item => item.name === name)
  // 副本的读写跟着成员权限走：规划师只读；执行官写、验收员跑命令，都拿可写副本。
  assert.equal(seat('规划').lease.work.copy, 'read-only')
  assert.equal(seat('执行').lease.work.copy, 'read-write')
  assert.equal(seat('验收').lease.work.copy, 'read-write')
})

test('model-only is allowed regardless of an engine tool-scope claim', async () => {
  const { store } = completedRoom(temp('lodge-policy-model-data-'))
  const engine = fakeEngine()
  const result = await run(store, {
    goal: '把启动说明写清楚',
    verify: 'manual',
    members: [{ role: 'lead', name: '规划', engine: 'claude' }],
    policy: { files: 'direct', network: 'model', external: 'ask' },
  }, engine)
  assert.equal(result.ok, true)
})

test('a member engine without tool scoping keeps asking', async () => {
  const { store } = completedRoom(temp('lodge-policy-claude-data-'))
  const engine = fakeEngine()
  const result = await run(store, {
    goal: '把启动说明写清楚',
    verify: 'manual',
    members: [{ role: 'lead', name: '规划', engine: 'claude' }],
    policy: { files: 'direct', network: 'proxy', external: 'auto' },
  }, engine)
  assert.equal(result.ok, true)
  const lead = engine.seatSettings.find(item => item.name === '规划')
  assert.equal(lead.lease.approval, 'ask')
})

test('a handoff brief with a long topic names the stage after the task, not the paperwork', async () => {
  const { store } = completedRoom(temp('lodge-handoff-title-data-'))
  const topic = '用户列表要显示姓名缩写：中文和英文各定一条规则，最多两个字符；再定重名时怎么办。'
  const result = await run(store, {
    goal: topic,
    name: '姓名缩写',
    verify: 'test',
    handoffBrief: {
      topic,
      consensus: ['中文取声母', '英文取首字母'],
      disagreements: [],
      constraints: [],
      todos: [],
    },
    members: [{ role: 'lead', name: '规划' }, { role: 'worker', name: '执行' }, { role: 'verifier', name: '验收' }],
  }, fakeEngine())
  assert.equal(result.ok, true)
  const stage = result.body.room.stages.find(item => item.kind === 'deliverable')
  assert.match(stage.title, /^用户列表要显示姓名缩写/)
  assert.doesNotMatch(stage.title, /完成交接简报/)
})

test('declared member skills are assigned to the created base member', async () => {
  const { store } = completedRoom(temp('lodge-skill-data-'))
  const engine = fakeEngine()
  const result = await run(store, {
    goal: '带一个复核技能',
    verify: 'manual',
    members: [
      { role: 'lead', name: '规划' },
      { role: 'worker', name: '执行' },
      { role: 'verifier', name: '验收', skills: ['evidence-review'] },
    ],
  }, engine)
  assert.equal(result.ok, true)
  assert.deepEqual(engine.skillAssignments, [
    { botId: 'member-规划', skills: skillsForRole('lead') },
    { botId: 'member-执行', skills: skillsForRole('worker') },
    { botId: 'member-验收', skills: [...skillsForRole('verifier'), 'evidence-review'] },
  ])
  assert.deepEqual(
    result.body.room.members.find(member => member.name === '验收').body.spec.skills,
    [...skillsForRole('verifier'), 'evidence-review'],
  )
})

test('member skills do not block room creation when the base library is off', async () => {
  const { store } = completedRoom(temp('lodge-skill-off-data-'))
  const engine = { ...fakeEngine(), features: async () => ({ skillsLibrary: false }) }
  const result = await run(store, {
    goal: '带一个复核技能',
    verify: 'manual',
    members: [
      { role: 'lead', name: '规划' },
      { role: 'worker', name: '执行' },
      { role: 'verifier', name: '验收', skills: ['evidence-review'] },
    ],
  }, engine)
  assert.equal(result.ok, true)
  assert.ok(engine.seatNames.length > 0)
})

test('a room name longer than 60 characters is rejected', async () => {
  const { store } = completedRoom(temp('lodge-name-limit-data-'))
  const result = await run(store, {
    goal: '取个长名字',
    name: '房'.repeat(61),
    verify: 'manual',
    members: [{ role: 'lead', name: '规划' }, { role: 'worker', name: '执行' }, { role: 'verifier', name: '验收' }],
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'invalid')
  assert.match(result.error, /60/)
})

test('a non-git directory is edited in place without a worker copy', async () => {
  const root = temp('lodge-direct-room-')
  const source = join(root, 'docs')
  mkdirSync(source, { recursive: true })
  writeFileSync(join(source, 'README.md'), '# docs\n')
  writeFileSync(join(source, '.env'), 'TOKEN=secret\n')
  const previousRoot = process.env.CREW_WORKSPACE_ROOT
  const previousCopy = process.env.CREW_COPY_ROOT
  process.env.CREW_WORKSPACE_ROOT = join(root, 'workspace')
  process.env.CREW_COPY_ROOT = join(root, 'copies')
  try {
    const store = createStore({ dataDir: temp('lodge-direct-data-') })
    const result = await run(store, {
      goal: '整理文档',
      verify: 'manual',
      repoPath: source,
      members: [{ role: 'lead', name: '规划' }, { role: 'worker', name: '执行' }, { role: 'verifier', name: '验收' }],
    })
    assert.equal(result.ok, true)
    const room = result.body.room
    assert.equal(room.workspace.provider, 'direct')
    assert.equal(room.workspace.capabilities.isolation, 'direct')
    assert.equal(room.workspace.capabilities.vcs, 'none')
    assert.equal(room.workspace.capabilities.commit, false)
    assert.equal(room.repoPath, source)
    const verifier = room.members.find(member => member.role === 'verifier')
    assert.equal(verifier.permissions.exec, false)
    assert.deepEqual(verifier.toolSurface, ['read'])
    assert.equal(existsSync(join(source, '.git')), false)
    assert.equal(existsSync(join(source, 'README.md')), true)
    const verifierPath = room.worktrees.verifier
    assert.notEqual(verifierPath, source)
    assert.equal(existsSync(join(verifierPath, 'README.md')), true)
    assert.equal(existsSync(join(verifierPath, '.env')), false)
    assert.equal(existsSync(join(root, 'copies')), true)
  } finally {
    if (previousRoot === undefined) delete process.env.CREW_WORKSPACE_ROOT
    else process.env.CREW_WORKSPACE_ROOT = previousRoot
    if (previousCopy === undefined) delete process.env.CREW_COPY_ROOT
    else process.env.CREW_COPY_ROOT = previousCopy
    rmSync(root, { recursive: true, force: true })
  }
})

test('a studio without a chosen folder starts on a plain copy', async () => {
  const { store } = completedRoom(temp('lodge-plain-default-data-'))
  const result = await run(store, {
    goal: '整理图片',
    roomType: 'studio',
    verify: 'manual',
  })
  assert.equal(result.ok, true, result.error)
  const room = result.body.room
  assert.equal(room.workspace.provider, 'plain')
  assert.equal(room.workspace.sourceGenerated, true)
  assert.ok(Object.values(room.worktrees).every(path => typeof path === 'string' && path !== ''))
})

test('an unknown workspace provider fails before creating anything', async () => {
  const { store } = completedRoom(temp('lodge-resume-data-'))
  const result = await run(store, {
    goal: '试试未知 provider',
    verify: 'manual',
    repoPath: gitRepo(),
    workspaceProvider: 'nope',
    members: [{ role: 'lead', name: '规划' }, { role: 'worker', name: '执行' }, { role: 'verifier', name: '验收' }],
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'invalid')
})

test('a plan with more than three questions is rejected, not silently trimmed', async () => {
  const { store } = completedRoom(temp('lodge-plan-limit-data-'))
  const result = await run(store, {
    goal: '验证开工卡问题上限',
    verify: 'test',
    repoPath: gitRepo(),
    members: [{ role: 'lead', name: '规划' }, { role: 'worker', name: '执行' }, { role: 'verifier', name: '验收' }],
    plan: {
      done: ['有一条可核对的 done'],
      answers: [
        { question: 'a', answer: '1' },
        { question: 'b', answer: '2' },
        { question: 'c', answer: '3' },
        { question: 'd', answer: '4' },
      ],
    },
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /最多 3 个问题/)
})

test('a confirmed plan starts at delivery but keeps the final acceptance stage', async () => {
  const { store } = completedRoom(temp('lodge-three-stage-data-'))
  const result = await run(store, {
    goal: '三段式房间',
    verify: 'test',
    repoPath: gitRepo(),
    members: [{ role: 'lead', name: '队长' }, { role: 'worker', name: '执行' }, { role: 'verifier', name: '验收' }],
    plan: { done: ['验收命令通过'], answers: [{ question: '范围？', answer: '只改一处' }] },
  })
  assert.equal(result.ok, true)
  const room = result.body.room
  assert.deepEqual(room.stages.map(stage => stage.kind), ['decision', 'deliverable', 'decision'])
  assert.equal(room.stages[0].state, 'passed')
  assert.equal(room.stages[1].state, 'active')
  assert.equal(room.stages[2].state, 'pending')
  assert.equal(room.stages[2].title, '验收与结论')
})

test('a supplied plan with independent packages creates a parallel room', async () => {
  const { store } = completedRoom(temp('lodge-parallel-plan-data-'))
  const result = await run(store, {
    goal: '两个独立文件',
    verify: 'test',
    repoPath: gitRepo(),
    members: [
      { role: 'lead', name: '队长' },
      { role: 'worker', name: '执行甲' },
      { role: 'worker', name: '执行乙' },
      { role: 'verifier', name: '验收' },
    ],
    plan: {
      contract: {
        outcomes: [
          { id: 'a', statement: 'a.txt 有 A', observable: 'a.txt 包含 A', acceptance: { kind: 'judgment', why: '看文件内容' } },
          { id: 'b', statement: 'b.txt 有 B', observable: 'b.txt 包含 B', acceptance: { kind: 'judgment', why: '看文件内容' } },
        ],
        boundaries: ['只改两个文件'],
        nonGoals: ['不改其他文件'],
      },
      stages: [{
        title: '写两个文件',
        deliverable: '两个文件各一行',
        clauseIds: ['a', 'b'],
        packages: [
          { title: '写 a', files: ['a.txt'], clauseIds: ['a'] },
          { title: '写 b', files: ['b.txt'], clauseIds: ['b'] },
        ],
      }],
    },
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.body.room.orchestration, 'parallel')
})

test('a plan can declare multiple work stages between alignment and acceptance', async () => {
  const { store } = completedRoom(temp('lodge-plan-stages-data-'))
  const result = await run(store, {
    goal: '多阶段拆解',
    verify: 'test',
    repoPath: gitRepo(),
    members: [{ role: 'lead', name: '队长' }, { role: 'worker', name: '执行' }, { role: 'verifier', name: '验收' }],
    plan: {
      done: ['两段都通过'],
      stages: [
        { title: '实现', deliverable: '功能可用' },
        { title: '回归', deliverable: '回归通过' },
      ],
    },
  })
  assert.equal(result.ok, true)
  const room = result.body.room
  assert.deepEqual(room.stages.map(stage => stage.title), ['目标对齐', '实现', '回归', '验收与结论'])
  assert.deepEqual(room.stages.map(stage => stage.state), ['passed', 'active', 'pending', 'pending'])
  assert.equal(room.stages[2].deliverable, '回归通过')
})

test('legacy room types fail closed', async () => {
  for (const roomType of ['task', 'roundtable', 'archive']) {
    const { store } = completedRoom(temp(`lodge-legacy-${roomType}-data-`))
    const result = await run(store, {
      goal: '旧房型不再接受',
      roomType,
      repoPath: gitRepo(),
    })
    assert.equal(result.ok, false)
    assert.match(result.error, /未知的房间类型/)
  }
})

test('unknown room types fail closed', async () => {
  const { store } = completedRoom(temp('lodge-room-type-data-'))
  const result = await run(store, {
    goal: '未知房型',
    roomType: 'mystery',
    repoPath: gitRepo(),
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /未知的房间类型/)
})

test('a chat room has a fixed four-per-round cap and no trust ladder', async () => {
  const { store } = completedRoom(temp('lodge-chat-rules-data-'))
  const engine = fakeEngine()
  const result = await run(store, {
    goal: '圆桌讨论一下交付边界',
    roomType: 'chat',
  }, engine)
  assert.equal(result.ok, true)
  const room = result.body.room
  // 发言上限按今晚人数 + 2 在第一轮开跑时写入，建房时不预设。
  assert.equal(room.chat.turnLimit, null)
  assert.equal('trust' in room, false)
  assert.equal('stages' in room, false)
  // 聊天室自带固定六人班底；建房时不再让人挑人。
  assert.deepEqual(room.members.map(member => member.name), ['老周', '小林', '阿岚', '大陈', '苏越', '韩工'])
  assert.deepEqual(room.members.map(member => member.permissions), Array(6).fill({ read: true, exec: false, write: false }))
  assert.deepEqual(room.members.map(member => member.body.spec.skills), Array(6).fill([]))
  assert.deepEqual(room.members.map(member => member.stance), ['proposer', 'critic', 'synthesizer', 'synthesizer', 'critic', 'critic'])
  assert.deepEqual(room.members.map(member => member.voice), [
    '先问方向，再问代价。',
    '先找漏洞，再谈信心。',
    '先说场景，再说感受。',
    '先问能不能落地。',
    '先看长期代价。',
    '先看边界之外。',
  ])
  assert.deepEqual(engine.skillAssignments, [])
})

test('studio and chat both close member reply mentions', async () => {
  const calls = []
  const engine = fakeEngine()
  const createRoom = engine.createRoom
  engine.createRoom = async args => {
    calls.push(args)
    return createRoom(args)
  }
  const studio = await run(completedRoom(temp('lodge-studio-mentions-')).store, {
    goal: 'studio goal',
    roomType: 'studio',
    verify: 'manual',
    members: [
      { role: 'lead', name: '规划' },
      { role: 'worker', name: '执行' },
      { role: 'verifier', name: '验收' },
    ],
  }, engine)
  const chat = await run(completedRoom(temp('lodge-chat-mentions-')).store, {
    goal: 'chat goal',
    roomType: 'chat',
  }, engine)
  assert.equal(studio.ok, true)
  assert.equal(chat.ok, true)
  const mainRoom = goal => calls.find(call => call.goal === goal && call.responder !== undefined)
  assert.equal(mainRoom('studio goal')?.followMentions, false)
  assert.equal(mainRoom('chat goal')?.followMentions, false)
})

test('chat speakers can pin their own engine; the model stays the engine\'s business', async () => {
  const { store } = completedRoom(temp('lodge-chat-member-model-'))
  const result = await run(store, {
    goal: '聊聊说话的人',
    roomType: 'chat',
    members: [
      { role: 'worker', name: '甲', engine: 'pi', model: 'deepseek/deepseek-flash' },
      { role: 'worker', name: '乙' },
      { role: 'worker', name: '丙' },
    ],
  })
  assert.equal(result.ok, true)
  const members = result.body.room.members
  assert.equal(members[0].body.engine, 'pi')
  // 请求里带的模型不再进入产品：成员只记引擎，模型取引擎自己的默认值（这台测试引擎没有默认值）。
  assert.notEqual(members[0].body.model, 'deepseek/deepseek-flash')
  assert.equal(members[0].name, '甲')
})

test('a single-vendor studio records the downgrade', async () => {
  const { store } = completedRoom(temp('lodge-independence-prefer-'))
  // 一家厂商也能组队：这里要的是“只有一家”的降级，不是某一家引擎的工具面。
  const engine = fakeEngine({ available: ['pi'] })
  engine.capabilities = () => ({ provisioning: true, mentions: true, mcp: false })
  engine.instances = async () => [{ id: 'pi', engine: 'pi', available: true, capabilities: { approvalReview: true, tools: true, contracts: true, scope: 'exact' } }]
  const result = await run(store, {
    goal: '默认允许同厂商但标注降级',
    roomType: 'studio',
    verify: 'manual',
    members: [
      { role: 'lead', name: '规划' },
      { role: 'worker', name: '执行' },
      { role: 'verifier', name: '验收' },
    ],
  }, engine)
  assert.equal(result.ok, true)
  assert.equal(result.body.room.independence, 'none')
})

test('studio creation waits for human review when the handoff has disagreements', async () => {
  const store = createStore({ dataDir: temp('lodge-handoff-gate-data-') })
  const handoffBrief = {
    topic: '发布前检查',
    consensus: ['先做最小版本'],
    disagreements: ['是否自动回滚'],
    constraints: ['单文件'],
    todos: ['写初稿'],
  }
  const body = {
    goal: '发布前检查',
    verify: 'manual',
    handoffBrief,
    sourceRoomId: 'room-chat-source',
    sourceName: '圆桌',
    members: [{ role: 'lead', name: '规划' }, { role: 'worker', name: '执行' }, { role: 'verifier', name: '验收' }],
  }
  const rejected = await run(store, body)
  assert.equal(rejected.ok, false)
  assert.equal(rejected.reason, 'invalid')
  assert.match(rejected.error, /待确认/)

  const accepted = await run(store, { ...body, handoffBriefReviewed: true })
  assert.equal(accepted.ok, true)
  assert.equal(accepted.body.room.gate.humanReviewed, true)
  assert.ok(accepted.body.room.gate.reviewedAt > 0)
  assert.equal(accepted.body.room.handoffBrief.disagreements[0], '是否自动回滚')
  assert.equal(accepted.body.room.transfer.kind, 'handoff')
  assert.equal(accepted.body.room.transfer.fromRoomId, 'room-chat-source')
  assert.equal(accepted.body.room.transfer.fromRoomName, '圆桌')
})

test('a long handoff brief topic becomes a short delivery step', async () => {
  const store = createStore({ dataDir: temp('lodge-handoff-stage-data-') })
  const handoffBrief = {
    topic: '把欢迎语写进 WELCOME.md，并保证任何新成员第一次进来就能看见',
    consensus: ['单句中文'],
    disagreements: [],
    constraints: ['不超过 20 字'],
    todos: ['定稿'],
  }
  const result = await run(store, {
    goal: handoffBrief.topic,
    verify: 'manual',
    handoffBrief,
    members: [{ role: 'lead', name: '规划' }, { role: 'worker', name: '执行' }, { role: 'verifier', name: '验收' }],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.body.room.stages.map(stage => stage.title), [
    '写入 WELCOME.md',
    '验收与结论',
  ])
})

test('a handoff brief reaches the member bulletin and the opening prompt', async () => {
  const store = createStore({ dataDir: temp('lodge-handoff-bulletin-data-') })
  const bulletins = []
  const engine = fakeEngine()
  const createRoom = engine.createRoom
  engine.createRoom = async args => {
    bulletins.push(args.bulletin ?? '')
    return createRoom(args)
  }
  const handoffBrief = {
    topic: '发布检查',
    consensus: ['先做最小版本'],
    disagreements: [],
    constraints: ['单文件'],
    todos: ['写初稿'],
  }
  const result = await run(store, {
    goal: '发布检查',
    verify: 'manual',
    handoffBrief,
    members: [{ role: 'lead', name: '规划' }, { role: 'worker', name: '执行' }, { role: 'verifier', name: '验收' }],
  }, engine)
  assert.equal(result.ok, true)
  assert.ok(bulletins.some(text => /交接简报/.test(text) && /共识：先做最小版本/.test(text)))
})

test('a studio receipt becomes the chat room receipt and transfer record', async () => {
  const store = createStore({ dataDir: temp('lodge-receipt-data-') })
  const receipt = {
    result: '发布检查',
    completeness: '2/2 阶段完成',
    checks: ['npm test 通过'],
    paths: [],
    openQuestions: ['是否需要自动回滚？'],
  }
  const result = await run(store, {
    goal: '评审这次交付：发布检查',
    roomType: 'chat',
    verify: 'manual',
    receipt,
    sourceRoomId: 'room-studio-source',
    sourceName: '发布检查',
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.body.room.receipt, receipt)
  assert.equal(result.body.room.transfer.kind, 'receipt')
  assert.equal(result.body.room.transfer.fromRoomId, 'room-studio-source')
  assert.ok(result.body.room.transfer.at > 0)
})



test('the computer is a workspace: studio only, provider required, executors get the hands', async () => {
  const saved = process.env.LODGE_DESKTOP_MCP_URL
  try {
    delete process.env.LODGE_DESKTOP_MCP_URL
    const { store } = completedRoom(temp('lodge-desktop-missing-'))
    const missing = await run(store, { goal: '把报价单填完', workspaceProvider: 'desktop' }, fakeEngine())
    assert.equal(missing.ok, false)
    assert.match(missing.error, /提供方/)

    process.env.LODGE_DESKTOP_MCP_URL = 'http://127.0.0.1:8897/mcp'
    const chat = await run(completedRoom(temp('lodge-desktop-chat-')).store, {
      goal: '聊聊天',
      roomType: 'chat',
      workspaceProvider: 'desktop',
    }, fakeEngine(), null, null, { ...createCrewPorts(), desktopMcp: { ensure: async () => true } })
    assert.equal(chat.ok, false)
    assert.match(chat.error, /聊天室不能/)

    const engine = fakeEngine()
    const studio = await run(completedRoom(temp('lodge-desktop-studio-')).store, {
      goal: '把报价单填完',
      verify: 'manual',
      workspaceProvider: 'desktop',
      members: [{ role: 'lead', name: '规划' }, { role: 'worker', name: '执行' }, { role: 'verifier', name: '验收' }],
    }, engine, null, null, { ...createCrewPorts(), desktopMcp: { ensure: async () => true } })
    assert.equal(studio.ok, true)
    assert.equal(studio.body.room.workspace.capabilities.desktop, true)
    const worker = engine.seatSettings.find(settings => settings.name === '执行')
    assert.ok(worker.lease.mcp.servers.includes('desktop'), 'the executor gets the computer tools')
    assert.deepEqual(worker.lease.mcp.auto, ['desktop'], 'the workspace choice is the consent')
    const verifier = engine.seatSettings.find(settings => settings.name === '验收')
    assert.equal(verifier.lease.mcp.servers.includes('desktop'), false, 'the verifier does not')
  } finally {
    if (saved === undefined) delete process.env.LODGE_DESKTOP_MCP_URL
    else process.env.LODGE_DESKTOP_MCP_URL = saved
  }
})

test('a chat room enters execution in place instead of opening a second room', async () => {
  const dataDir = temp('lodge-promote-data-')
  const store = createStore({ dataDir })
  const scratch = temp('lodge-promote-chat-')
  // 短 id 同时是工作区目录名：测试每跑一次都要换一个，不能撞上上一轮留下的副本。
  const chat = {
    id: `room-${Math.random().toString(16).slice(2, 10)}`,
    kind: 'room',
    roomType: 'chat',
    name: '羽仙记结尾',
    goal: '把结尾改得更看得见',
    state: 'active',
    live: true,
    repoPath: scratch,
    sourceRepo: scratch,
    workspace: { provider: 'plain', capabilities: { vcs: 'none', isolation: 'none' } },
    members: [],
    chatRoom: { id: 'chat-old', sessionRef: 'thread-old' },
    chatHost: { memberRef: 'host-old' },
    messages: [],
    version: 3,
    createdAt: 1_700_000_000_000,
  }
  store.writeRoom(chat)
  store.appendMessage(chat.id, { kind: 'chat_conclusion', authorId: 'lodge', text: '结尾改成动作。', meta: {} })
  const engine = fakeEngine()
  const result = await run(
    store,
    { roomType: 'studio', goal: chat.goal, name: chat.name },
    engine,
    null,
    null,
    null,
    store.readRoom(chat.id),
  )
  assert.equal(result.ok, true)
  const room = result.body.room
  // 同一间房：id、名字、创建时间不变；房型换成执行；对话还在，时间线接着往下走。
  assert.equal(room.id, chat.id)
  assert.equal(room.roomType, 'studio')
  assert.equal(room.name, '羽仙记结尾')
  assert.equal(room.createdAt, chat.createdAt)
  const messages = store.readMessages(chat.id)
  assert.equal(messages.some(message => message.kind === 'chat_conclusion'), true)
  assert.equal(messages.some(message => message.text === '讨论有了结论；这间房进入执行。'), true)
  // 讨论用的身体和群退掉了，执行重新开了一套（规划师先开工）。
  assert.equal(engine.deleted.includes('host-old'), true)
  assert.equal(engine.deleted.includes('chat-old'), true)
  assert.deepEqual(room.members.map(member => member.role), ['lead'])
  // 人选的非 git 文件夹是用户数据：进入执行只换工作区，不删这个目录。
  assert.equal(existsSync(scratch), true)
})

test('promotion removes only the chat room’s platform-generated temp folder', async () => {
  const store = createStore({ dataDir: temp('lodge-promote-temp-data-') })
  const scratch = temp('lodge-promote-temp-chat-')
  const chat = {
    id: `room-${Math.random().toString(16).slice(2, 10)}`,
    kind: 'room',
    roomType: 'chat',
    name: '临时讨论',
    goal: '先聊清楚再动手',
    state: 'active',
    live: true,
    repoPath: scratch,
    sourceRepo: scratch,
    workspace: { provider: 'plain', capabilities: { vcs: 'none', isolation: 'none' }, sourceGenerated: true },
    members: [],
    chatRoom: { id: 'chat-temp', sessionRef: 'thread-temp' },
    chatHost: { memberRef: 'host-temp' },
    messages: [],
    version: 1,
    createdAt: 1_700_000_000_001,
  }
  store.writeRoom(chat)
  const engine = fakeEngine()
  const result = await run(
    store,
    { roomType: 'studio', goal: chat.goal, name: chat.name },
    engine,
    null,
    null,
    null,
    store.readRoom(chat.id),
  )
  assert.equal(result.ok, true)
  // 平台生成的讨论目录跟着讨论一起收掉；它不属于交付。
  assert.equal(existsSync(scratch), false)
})

test('promotion keeps a generated git source that the studio itself reuses', async () => {
  const store = createStore({ dataDir: temp('lodge-promote-git-data-') })
  const repo = gitRepo()
  const chat = {
    id: `room-${Math.random().toString(16).slice(2, 10)}`,
    kind: 'room',
    roomType: 'chat',
    name: '仓库里讨论',
    goal: '在仓库里做一处改动',
    state: 'active',
    live: true,
    repoPath: repo,
    sourceRepo: repo,
    // 没选文件夹的聊天室也会拿到一个平台生成的 git 源；工作室进入执行时沿用它。
    workspace: { provider: 'git', capabilities: { vcs: 'git' }, sourceGenerated: true },
    members: [],
    chatRoom: { id: 'chat-git', sessionRef: 'thread-git' },
    chatHost: { memberRef: 'host-git' },
    messages: [],
    version: 1,
    createdAt: 1_700_000_000_002,
  }
  store.writeRoom(chat)
  const result = await run(
    store,
    { roomType: 'studio', goal: chat.goal, name: chat.name },
    fakeEngine(),
    null,
    null,
    null,
    store.readRoom(chat.id),
  )
  assert.equal(result.ok, true)
  assert.equal(result.body.room.sourceRepo, repo)
  // 执行用的是同一个源仓库；退役讨论成员时不能把源一起删掉。
  assert.equal(existsSync(repo), true)
})

test('a failed promotion reattaches the chat instead of taking the discussion down with it', async () => {
  const store = createStore({ dataDir: temp('lodge-promote-fail-data-') })
  const scratch = temp('lodge-promote-fail-chat-')
  const chat = {
    id: `room-${Math.random().toString(16).slice(2, 10)}`,
    kind: 'room',
    roomType: 'chat',
    name: '羽仙记结尾',
    goal: '把结尾改得更看得见',
    state: 'active',
    live: true,
    repoPath: scratch,
    sourceRepo: scratch,
    workspace: { provider: 'plain', capabilities: { vcs: 'none', isolation: 'none' } },
    members: [],
    chatRoom: { id: 'chat-old', sessionRef: 'thread-old' },
    chatHost: { memberRef: 'host-old' },
    messages: [],
    version: 3,
    createdAt: 1_700_000_000_000,
  }
  store.writeRoom(chat)
  const base = fakeEngine()
  const engine = {
    ...base,
    // 成员身体建不起来：工作室停在存储之前，聊天室必须原样回来。
    createMemberBot: async () => { throw new Error('基座没起来') },
  }
  const events = []
  const live = {
    attach: async room => { events.push(`attach:${room.roomType}`) },
    detach: id => { events.push(`detach:${id}`) },
    startStage: async () => {},
    startChat: async () => {},
    sendToMember: async () => ({ messageId: null }),
  }
  await assert.rejects(
    createRealRoom({
      store,
      engine,
      live,
      emit: () => {},
      body: { roomType: 'studio', goal: chat.goal, name: chat.name },
      workspace: null,
      ports: createCrewPorts(),
      parentRoom: null,
      intoRoom: store.readRoom(chat.id),
    }),
    /房间没能建起来/,
  )
  // 先摘下来，失败后原样接回去；旧的成员和群一个都没退，讨论的临时目录也还在。
  assert.deepEqual(events, [`detach:${chat.id}`, 'attach:chat'])
  assert.deepEqual(engine.deleted, [])
  assert.equal(existsSync(scratch), true)
  assert.equal(store.readRoom(chat.id).roomType, 'chat')
})

test('a failed first-round write leaves no half-built room or project', async () => {
  const store = createStore({ dataDir: temp('lodge-create-transaction-') })
  store.writeWorkRound = () => { throw new Error('round write failed') }
  await assert.rejects(
    run(store, { roomType: 'studio', goal: '把导出按钮做出来', verify: 'manual' }, fakeEngine()),
    /房间没能建起来/,
  )
  // 项目、房间和第一轮同一次提交：轮次写失败，房间和项目也一起回滚。
  assert.deepEqual(store.readRooms(), [])
  assert.deepEqual(store.readProjects(), [])
})

test('only a chat room can enter execution', async () => {
  const { store } = completedRoom(temp('lodge-promote-guard-'))
  const studio = store.readRoom('room-complete-test')
  const result = await run(store, { goal: '不该发生', roomType: 'studio' }, fakeEngine(), null, null, null, studio)
  assert.equal(result.ok, false)
  assert.match(result.error, /聊天室/)
})
