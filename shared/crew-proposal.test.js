import assert from 'node:assert/strict'
import test from 'node:test'
import { needsParallelOrchestration, normalizeCrewProposal, pathsOf } from './crew-proposal.js'

const contract = {
  outcomes: [{
    id: 'export',
    statement: '导出按钮能用',
    observable: '点导出会下载 CSV',
    acceptance: { kind: 'judgment', why: '点一次导出，确认下载到 CSV' },
  }],
  boundaries: ['只改导出'],
  nonGoals: ['不做移动端'],
  assumptions: ['仓库可写'],
}

const proposal = over => ({
  contract,
  plan: {
    stages: [{ title: '实现', deliverable: '导出按钮能用', clauseIds: ['export'], packages: [{ title: 'a', files: ['src/a.js'], clauseIds: ['export'], executor: 'main' }] }],
  },
  crew: { executors: [{ id: 'main', engine: 'claude', model: 'x' }] },
  ...over,
})

test('a plan whose example cannot tell “remove” from “replace with -” is refused', () => {
  const result = normalizeCrewProposal(proposal({
    contract: {
      ...contract,
      outcomes: [{
        ...contract.outcomes[0],
        acceptance: { kind: 'evidence', visual: false, examples: [{ input: 'Hello,  World!!', expect: 'hello-world' }] },
      }],
    },
  }))
  assert.match(result.error, /区分不了“删掉”和“换成 -”/)
  assert.match(result.error, /标点不紧挨空格/)
})

test('a dependency may only point at an earlier step', () => {
  const outcomes = [
    { ...contract.outcomes[0], id: 'a', statement: 'a', observable: 'a' },
    { ...contract.outcomes[0], id: 'b', statement: 'b', observable: 'b', dependsOn: ['a'] },
  ]
  const stages = [
    { title: '一', deliverable: 'a', clauseIds: ['a'], packages: [{ title: 'a', files: ['src/a.js'], clauseIds: ['a'], executor: 'main' }] },
    { title: '二', deliverable: 'b', clauseIds: ['b'], packages: [{ title: 'b', files: ['src/b.js'], clauseIds: ['b'], executor: 'main' }] },
  ]
  const ok = normalizeCrewProposal(proposal({ contract: { ...contract, outcomes }, plan: { stages } }))
  assert.equal(ok.error, undefined)
  assert.deepEqual(ok.proposal.contract.outcomes[1].dependsOn, ['a'])

  const sameStage = normalizeCrewProposal(proposal({
    contract: { ...contract, outcomes },
    plan: {
      stages: [{
        title: '一步做完',
        deliverable: 'a b',
        clauseIds: ['a', 'b'],
        packages: [{ title: 'ab', files: ['src/a.js'], clauseIds: ['a', 'b'], executor: 'main' }],
      }],
    },
  }))
  assert.match(sameStage.error, /依赖只能指向更早的步骤/)

  const unknown = normalizeCrewProposal(proposal({
    contract: { ...contract, outcomes: [outcomes[0], { ...outcomes[1], dependsOn: ['nope'] }] },
    plan: { stages },
  }))
  assert.match(unknown.error, /依赖了不存在的要求/)
})

test('a plan with an over-long example is refused with the fix', () => {
  const long = `node -e "${'x'.repeat(600)}"`
  const result = normalizeCrewProposal(proposal({
    contract: {
      ...contract,
      outcomes: [{
        ...contract.outcomes[0],
        acceptance: { kind: 'evidence', examples: [{ input: long, expect: 'ok' }] },
      }],
    },
  }))
  assert.match(result.error, /太长/)
  assert.match(result.error, /脚本/)
})

test('visual inputs must also be inputs, and must actually be visual', () => {
  const missing = normalizeCrewProposal(proposal({
    plan: { ...proposal().plan, inputs: [], visualInputs: ['assets/a.png'] },
  }))
  assert.match(missing.error, /没有写进 plan\.inputs/)

  const notVisual = normalizeCrewProposal(proposal({
    plan: { ...proposal().plan, inputs: ['src/a.js'], visualInputs: ['src/a.js'] },
  }))
  assert.match(notVisual.error, /不是图片或 HTML/)

  const ok = normalizeCrewProposal(proposal({
    plan: { ...proposal().plan, inputs: ['assets/a.png'], visualInputs: ['assets/a.png'] },
  }))
  assert.equal(ok.error, undefined)
  assert.deepEqual(ok.proposal.plan.visualInputs, ['assets/a.png'])

  // 明确声明“这些输入不用看图”也要保留空数组，不能和“没声明”混在一起。
  const explicitNone = normalizeCrewProposal(proposal({
    plan: { ...proposal().plan, inputs: ['assets/a.png'], visualInputs: [] },
  }))
  assert.equal(explicitNone.error, undefined)
  assert.deepEqual(explicitNone.proposal.plan.visualInputs, [])
})

test('a plan and crew normalize into bounded fields', () => {
  const result = normalizeCrewProposal({
    why: ' 先做最小版 ',
    assumptions: [' 根目录可写 ', ''],
    notDoing: [' 不做移动端 '],
    ...proposal(),
  })
  assert.equal(result.error, undefined)
  assert.equal(result.proposal.why, '先做最小版')
  assert.deepEqual(result.proposal.assumptions, ['根目录可写'])
  assert.deepEqual(result.proposal.notDoing, ['不做移动端'])
  assert.deepEqual(result.proposal.plan.stages[0].packages[0].files, ['src/a.js'])
  assert.equal(result.proposal.plan.stages[0].deliverable, '导出按钮能用')
  assert.deepEqual(result.proposal.plan.stages[0].clauseIds, ['export'])
  assert.equal('acceptance' in result.proposal.plan.stages[0], false)
})

test('contract outcomes and clause references match regardless of case', () => {
  const result = normalizeCrewProposal({
    contract: { ...contract, outcomes: [{ id: 'C1', statement: '导出能用', observable: '点导出会下载 CSV', acceptance: { kind: 'judgment', why: '点一次导出' } }] },
    plan: { stages: [{ title: '实现', deliverable: '能导出', clauseIds: ['C1'], packages: [{ title: 'a', files: ['src/a.js'], clauseIds: ['c1'], executor: 'main' }] }] },
    crew: { executors: [{ id: 'main', engine: 'claude', model: 'x' }] },
  })
  assert.equal(result.error, undefined)
  assert.deepEqual(result.proposal.contract.outcomes.map(item => item.id), ['c1'])
  assert.deepEqual(result.proposal.plan.stages[0].clauseIds, ['c1'])
  assert.deepEqual(result.proposal.plan.stages[0].packages[0].clauseIds, ['c1'])
})

test('done is a projection of the contract, not a second input', () => {
  const result = normalizeCrewProposal({
    ...proposal(),
    plan: { ...proposal().plan, done: ['自己另写的完成条件'] },
  })
  assert.equal(result.error, undefined)
  assert.deepEqual(result.proposal.plan.done, ['导出按钮能用'])
})

test('a contract without boundaries or non-goals is rejected', () => {
  assert.match(normalizeCrewProposal({ ...proposal(), contract: { ...contract, boundaries: [] } }).error, /没有边界/)
  assert.match(normalizeCrewProposal({ ...proposal(), contract: { ...contract, nonGoals: [] } }).error, /没有非目标/)
})

test('every outcome must say how it will be checked', () => {
  const unchecked = normalizeCrewProposal({
    ...proposal(),
    contract: { ...contract, outcomes: [{ id: 'export', statement: '导出能用', observable: '点了会下载' }] },
  })
  assert.match(unchecked.error, /没有写怎么验收/)
})

test('an evidence outcome without examples is refused before execution', () => {
  const missing = normalizeCrewProposal({
    ...proposal(),
    contract: {
      ...contract,
      outcomes: [{
        id: 'export',
        statement: '导出能用',
        observable: '点了会下载',
        acceptance: { kind: 'evidence', visual: false },
      }],
    },
  })
  assert.match(missing.error, /没有给例子/)
  // 空 why 的 judgment 同样过不去：它没有被归化成一条可验收的要求。
  const noWhy = normalizeCrewProposal({
    ...proposal(),
    contract: {
      ...contract,
      outcomes: [{
        id: 'export',
        statement: '导出能用',
        observable: '点了会下载',
        acceptance: { kind: 'judgment', why: '  ' },
      }],
    },
  })
  assert.match(noWhy.error, /没有写怎么验收/)
})

test('a contract must declare visual consistently across outcomes', () => {
  const mixed = normalizeCrewProposal({
    ...proposal(),
    contract: {
      ...contract,
      outcomes: [
        { id: 'a', statement: 'a', observable: 'a', acceptance: { kind: 'judgment', visual: true, why: '看图' } },
        { id: 'b', statement: 'b', observable: 'b', acceptance: { kind: 'judgment', why: '读字' } },
      ],
    },
  })
  assert.match(mixed.error, /每条 acceptance 都要写 visual/)
})

test('the platform does not judge whether an expect reads like output', () => {
  // 平台只跑命令、比对输出；一句“像描述”的话照样进契约，由运行事实回答对错。
  // 真房教训的反面：文字规则越长，越像平台在替 agent 做判断。
  const prose = proposal({
    contract: {
      ...contract,
      outcomes: [{
        ...contract.outcomes[0],
        acceptance: { kind: 'evidence', examples: [{ input: 'ls assets', expect: '三张切片均存在' }] },
      }],
    },
  })
  assert.equal(normalizeCrewProposal(prose).error, undefined)
  // 长命令的上限仍由形状决定：存不下就当场说，不静默截断。
  const long = proposal({
    contract: {
      ...contract,
      outcomes: [{
        ...contract.outcomes[0],
        acceptance: { kind: 'evidence', examples: [{ input: `node -e "${'x'.repeat(600)}"`, expect: 'ok' }] },
      }],
    },
  })
  assert.match(normalizeCrewProposal(long).error, /太长/)
})

test('a package that names an absolute file path is refused, not repaired', () => {
  // 规划师副本的绝对路径在执行官的工作副本里不存在；平台不替它改，退回让它写相对路径。
  const result = normalizeCrewProposal(proposal({
    plan: {
      stages: [{
        title: '实现',
        deliverable: '导出按钮能用',
        clauseIds: ['export'],
        packages: [{ title: 'a', files: ['/Users/me/copy/src/a.js'], clauseIds: ['export'], executor: 'main' }],
      }],
    },
  }))
  assert.match(result.error, /绝对路径/)
  assert.match(result.error, /相对路径/)
})

test('every stage needs a package with files so the write boundary has a shape', () => {
  const noPackage = proposal()
  noPackage.plan.stages[0].packages = []
  assert.match(normalizeCrewProposal(noPackage).error, /没有工作包/)
  const noFiles = proposal()
  noFiles.plan.stages[0].packages = [{ title: 'a', files: [], clauseIds: ['export'] }]
  assert.match(normalizeCrewProposal(noFiles).error, /没有文件/)
})

test('every package names the clauses it proves, and together they cover the stage', () => {
  const noClauses = proposal()
  noClauses.plan.stages[0].packages = [{ title: 'a', files: ['src/a.js'] }]
  assert.match(normalizeCrewProposal(noClauses).error, /没有 clauseIds/)

  const unknown = proposal()
  unknown.plan.stages[0].packages = [{ title: 'a', files: ['src/a.js'], clauseIds: ['missing'] }]
  assert.match(normalizeCrewProposal(unknown).error, /本阶段没有的要求/)

  const twoOutcomes = {
    ...contract,
    outcomes: [
      ...contract.outcomes,
      { id: 'docs', statement: '有一页说明', observable: 'README 能照着做', acceptance: { kind: 'judgment', why: '照着 README 做一遍' } },
    ],
  }
  const uncovered = proposal()
  uncovered.contract = twoOutcomes
  uncovered.plan.stages[0].clauseIds = ['export', 'docs']
  uncovered.plan.stages[0].packages = [{ title: 'a', files: ['src/a.js'], clauseIds: ['export'] }]
  assert.match(normalizeCrewProposal(uncovered).error, /没有落到工作包/)
})

test('a stage can declare that it preserves behavior', () => {
  const result = normalizeCrewProposal({
    ...proposal(),
    plan: {
      stages: [{
        ...proposal().plan.stages[0],
        behavior: 'preserve',
      }],
    },
  })
  assert.equal(result.proposal.plan.stages[0].behavior, 'preserve')
  assert.equal(normalizeCrewProposal(proposal()).proposal.plan.stages[0].behavior, 'change')
})

test('every contract outcome must be assigned to a stage with an existing clause id', () => {
  const twoOutcomes = {
    ...contract,
    outcomes: [
      ...contract.outcomes,
      { id: 'docs', statement: '有一页说明', observable: 'README 能照着做', acceptance: { kind: 'judgment', why: '照着 README 做一遍' } },
    ],
  }
  assert.match(normalizeCrewProposal({ ...proposal(), contract: twoOutcomes }).error, /没有分配到/)
  assert.match(normalizeCrewProposal({
    ...proposal(),
    plan: { stages: [{ title: '实现', deliverable: '能用', clauseIds: ['missing'] }] },
  }).error, /契约里没有/)
  assert.match(normalizeCrewProposal({
    ...proposal(),
    plan: { stages: [{ title: '实现', deliverable: '能用' }] },
  }).error, /阶段/)
})

test('a proposal without a contract, stage, deliverable or executor fails closed', () => {
  assert.match(normalizeCrewProposal({ plan: proposal().plan, crew: proposal().crew }).error, /契约/)
  assert.match(normalizeCrewProposal({ contract, plan: { stages: [{ title: '实现' }] }, crew: proposal().crew }).error, /阶段/)
  assert.match(normalizeCrewProposal({ contract, plan: { stages: [] }, crew: proposal().crew }).error, /阶段/)
  assert.match(normalizeCrewProposal({ contract, plan: proposal().plan, crew: { executors: [] } }).error, /执行官/)
  assert.match(normalizeCrewProposal({
    contract,
    plan: proposal().plan,
    crew: { executors: [{ id: 'a', engine: 'claude', model: 'x', name: '同名' }, { id: 'b', engine: 'pi', model: 'y', name: '同名' }] },
  }).error, /重复/)
})

test('a malformed stage or executor is rejected, never silently dropped', () => {
  const stage = { title: '实现', deliverable: '能用', clauseIds: ['export'], packages: [{ title: 'a', files: ['src/a.js'], clauseIds: ['export'], executor: 'main' }] }
  const droppedStage = proposal()
  droppedStage.plan.stages = [stage, { title: '收尾', clauseIds: ['export'], packages: [{ title: 'b', files: ['src/b.js'], clauseIds: ['export'], executor: 'main' }] }]
  assert.match(normalizeCrewProposal(droppedStage).error, /第 2 个阶段/)
  const droppedExecutor = proposal()
  droppedExecutor.crew.executors.push({ id: 'next', engine: '', model: 'x' })
  assert.match(normalizeCrewProposal(droppedExecutor).error, /执行官缺 engine/)
})

test('the planner does not open verifiers; the normalized crew is executors only', () => {
  const result = normalizeCrewProposal({
    ...proposal(),
    crew: { executors: [{ id: 'main', engine: 'claude', model: 'x' }] },
  })
  assert.equal(result.error, undefined)
  assert.deepEqual(Object.keys(result.proposal.crew), ['executors'])
})

test('tests and the code they check cannot be split into two packages', () => {
  // 真房（真实评测 verify-catch）：规划师把「实现 slugify」和「补测试」拆成两个包并行，
  // 写测试的那位在自己的副本里没有实现，去读别人的工作副本，被写边界拦停。
  const stage = (packages, executors = [{ id: 'a', engine: 'claude' }, { id: 'b', engine: 'claude', name: '乙' }]) => ({
    contract,
    plan: { stages: [{ title: '实现', deliverable: '导出按钮能用', clauseIds: ['export'], packages }] },
    crew: { executors },
  })
  assert.match(normalizeCrewProposal(stage([
    { title: '实现', files: ['src/export.js'], clauseIds: ['export'], executor: 'a' },
    { title: '测试', files: ['test/export.test.js'], clauseIds: ['export'], executor: 'b' },
  ])).error, /测试.*并进写实现的包/)
  // 同一个包写实现和测试是正常的：一个人写完再跑。
  const single = stage(
    [{ title: '实现和测试', files: ['src/export.js', 'test/export.test.js'], clauseIds: ['export'], executor: 'a' }],
    [{ id: 'a', engine: 'claude' }],
  )
  assert.equal(normalizeCrewProposal(single).error, undefined)
  // 两个都不含测试的包照旧可以并行。
  assert.equal(normalizeCrewProposal(stage([
    { title: '甲', files: ['src/a.js'], clauseIds: ['export'], executor: 'a' },
    { title: '乙', files: ['src/b.js'], clauseIds: ['export'], executor: 'b' },
  ])).error, undefined)
})

test('packages name their executor explicitly, and references are validated', () => {
  const twoOutcomes = {
    ...contract,
    outcomes: [
      contract.outcomes[0],
      { ...contract.outcomes[0], id: 'docs', statement: '有一页说明', observable: 'README 能照着做', acceptance: { kind: 'judgment', why: '照着 README 做一遍' } },
    ],
  }
  const result = normalizeCrewProposal(proposal({
    contract: twoOutcomes,
    plan: {
      stages: [
        { title: '一', deliverable: '导出', clauseIds: ['export'], packages: [{ title: '导出', files: ['src/a.js'], clauseIds: ['export'], executor: 'claude' }] },
        { title: '二', deliverable: '说明', clauseIds: ['docs'], packages: [{ title: '说明', files: ['README.md'], clauseIds: ['docs'], executor: 'pi' }] },
      ],
    },
    crew: { executors: [{ id: 'claude', engine: 'claude' }, { id: 'pi', engine: 'pi' }] },
  }))
  assert.equal(result.error, undefined)
  assert.deepEqual(result.proposal.plan.stages.map(stage => stage.packages[0].executor), ['claude', 'pi'])
  assert.deepEqual(result.proposal.crew.executors.map(item => item.id), ['claude', 'pi'])

  const base = {
    contract,
    crew: { executors: [{ id: 'main', engine: 'claude' }] },
  }
  const packages = list => ({
    ...base,
    plan: { stages: [{ title: '实现', deliverable: '能用', clauseIds: ['export'], packages: list }] },
  })
  assert.match(normalizeCrewProposal(packages([
    { title: 'a', files: ['src/a.js'], clauseIds: ['export'] },
  ])).error, /没有 executor/)
  assert.match(normalizeCrewProposal(packages([
    { title: 'a', files: ['src/a.js'], clauseIds: ['export'], executor: 'ghost' },
  ])).error, /没有的执行官：ghost/)
  assert.match(normalizeCrewProposal(proposal({
    crew: { executors: [{ id: 'a', engine: 'claude' }, { id: 'b', engine: 'pi' }] },
    plan: { stages: [{ title: '实现', deliverable: '能用', clauseIds: ['export'], packages: [
      { title: 'x', files: ['src/a.js'], clauseIds: ['export'], executor: 'a' },
      { title: 'y', files: ['src/b.js'], clauseIds: ['export'], executor: 'a' },
    ] }] },
  })).error, /同一阶段一位执行官只能做一个包/)
  assert.match(normalizeCrewProposal(proposal({
    crew: { executors: [{ id: 'a', engine: 'claude' }, { id: 'b', engine: 'pi' }] },
    plan: { stages: [{ title: '实现', deliverable: '能用', clauseIds: ['export'], packages: [{ title: 'x', files: ['src/a.js'], clauseIds: ['export'], executor: 'a' }] }] },
  })).error, /没有分到任何工作包/)
  assert.match(normalizeCrewProposal(proposal({
    crew: { executors: [{ engine: 'claude' }] },
  })).error, /缺 id/)
  assert.match(normalizeCrewProposal(proposal({
    crew: { executors: [{ id: 'main', engine: 'claude' }, { id: 'MAIN', engine: 'pi' }] },
  })).error, /id 重复/)
})

test('parallel orchestration follows multiple packages in one stage', () => {
  assert.equal(needsParallelOrchestration([
    { packages: [{ executor: 'a' }, { executor: 'b' }] },
    { packages: [{ executor: 'a' }] },
  ]), true)
  assert.equal(needsParallelOrchestration([
    { packages: [{ executor: 'a' }] },
    { packages: [{ executor: 'b' }] },
  ]), false)
})

test('a clause that names a file proves it only after the stage that writes it', () => {
  // 真房（第 31 轮）：规划师把「report.md 可重跑」这条要求放在第 2 步，
  // 但第 2 步的工作包只写 hello.txt 和 tools/check.mjs——执行商照包写，验收员按契约判不通过，白跑一轮。
  const twoStages = plan => ({
    contract: {
      outcomes: [
        { id: 'hello', statement: 'hello.txt 存在', observable: 'cat hello.txt 有内容', acceptance: { kind: 'evidence', example: { input: 'a b', expect: 'a-b' } } },
        { id: 'report', statement: 'report.md 的结论成立', observable: 'cat report.md 有结论', acceptance: { kind: 'judgment', why: '读报告判断' } },
      ],
      boundaries: ['只改这些文件'],
      nonGoals: ['不装依赖'],
      assumptions: ['仓库可写'],
    },
    plan: { stages: plan },
    crew: { executors: [{ id: 'pi', engine: 'pi', model: 'x' }], verifiers: [{ engine: 'pi', model: 'y' }] },
  })
  const misplaced = normalizeCrewProposal(twoStages([
    {
      title: '落文件',
      deliverable: 'hello.txt',
      clauseIds: ['hello', 'report'],
      packages: [{ title: 'a', files: ['hello.txt'], clauseIds: ['hello', 'report'], executor: 'pi' }],
    },
    {
      title: '报告',
      deliverable: 'report.md',
      clauseIds: ['report'],
      packages: [{ title: 'b', files: ['report.md'], clauseIds: ['report'], executor: 'pi' }],
    },
  ]))
  assert.match(misplaced.error, /第 1 步的契约要求「report」提到 report\.md/)
  assert.match(misplaced.error, /要到第 2 步才写/)

  // 同一条要求放在写它的那一步就没事；提到别的目录里的文件也不算错。
  const placed = normalizeCrewProposal(twoStages([
    { title: '落文件', deliverable: 'hello.txt', clauseIds: ['hello'], packages: [{ title: 'a', files: ['hello.txt'], clauseIds: ['hello'], executor: 'pi' }] },
    { title: '报告', deliverable: 'report.md', clauseIds: ['report'], packages: [{ title: 'b', files: ['report.md'], clauseIds: ['report'], executor: 'pi' }] },
  ]))
  assert.equal(placed.error, undefined)
})

test('proof is submitted with the work, never a work package', () => {
  const planWith = packages => ({
    contract: {
      outcomes: [
        { id: 'hello', statement: 'hello.txt 存在且交付带 lodge-proof.json', observable: 'cat hello.txt 有内容', acceptance: { kind: 'judgment', why: '看交付' } },
      ],
      boundaries: ['只改这些文件'],
      nonGoals: ['不装依赖'],
      assumptions: ['仓库可写'],
    },
    plan: { stages: [{ title: '落文件', deliverable: 'hello.txt', clauseIds: ['hello'], packages }] },
    crew: { executors: [{ id: 'pi', engine: 'pi' }] },
  })
  // 证明不能是工作包里的文件，更不能成为单独一步/单独执行官的全部理由。
  const onlyProof = normalizeCrewProposal(planWith([
    { title: '证明', files: ['lodge-proof.json'], clauseIds: ['hello'], executor: 'pi' },
  ]))
  assert.match(onlyProof.error, /证明/)
  assert.match(onlyProof.error, /lodge-proof\.json/)
  const shard = normalizeCrewProposal(planWith([
    { title: 'hello', files: ['hello.txt'], clauseIds: ['hello'], executor: 'pi' },
    { title: '补证明', files: ['lodge-proof/2.json'], clauseIds: ['hello'], executor: 'pi' },
  ]))
  assert.match(shard.error, /证明/)
  // 要求里提到交付会带证明清单，并不要求把证明写进包；包只有真正要改的文件就通过。
  const real = normalizeCrewProposal(planWith([
    { title: 'hello', files: ['hello.txt'], clauseIds: ['hello'], executor: 'pi' },
  ]))
  assert.equal(real.error, undefined)
})

test('absolute runtime inputs are not mistaken for repository files', () => {
  assert.deepEqual(
    pathsOf('看 /Users/me/.data/inputs/group-1/a.png，然后把颜色写进 answer.txt'),
    ['answer.txt'],
  )
})

test('every outcome has to quote the goal when the goal is provided', () => {
  const goal = '把导出按钮做出来，别的先不动'
  const withoutCovers = normalizeCrewProposal(proposal(), { goal })
  assert.match(withoutCovers.error, /没有引用目标原文/)
  const invented = normalizeCrewProposal(proposal({
    contract: { ...contract, outcomes: [{ ...contract.outcomes[0], covers: ['把登录按钮做出来'] }] },
  }), { goal })
  assert.match(invented.error, /在目标里找不到/)
  const covered = normalizeCrewProposal(proposal({
    contract: { ...contract, outcomes: [{ ...contract.outcomes[0], covers: ['把导出按钮做出来'] }] },
  }), { goal })
  assert.equal(covered.error, undefined)
})

test('a package may cover a directory, not just an exact path', () => {
  const result = normalizeCrewProposal({
    contract: {
      outcomes: [{ id: 'checker', statement: 'tools/check.mjs 能跑', observable: 'node tools/check.mjs 退出 0', acceptance: { kind: 'evidence', example: { input: 'a b', expect: 'a-b' } } }],
      boundaries: ['只改 tools'],
      nonGoals: ['不装依赖'],
      assumptions: ['仓库可写'],
    },
    plan: {
      stages: [{ title: '实现', deliverable: '检查器', clauseIds: ['checker'], packages: [{ title: 'a', files: ['tools'], clauseIds: ['checker'], executor: 'pi' }] }],
    },
    crew: { executors: [{ id: 'pi', engine: 'pi', model: 'x' }], verifiers: [{ engine: 'pi', model: 'y' }] },
  })
  assert.equal(result.error, undefined)
})

test('covers may be goal sentence ids and are resolved before validation', () => {
  const goal = '先做导出。再补测试。'
  const result = normalizeCrewProposal(proposal({
    contract: {
      ...contract,
      outcomes: [{ ...contract.outcomes[0], covers: ['g1'] }],
    },
  }), { goal })
  assert.equal(result.error, undefined)
  assert.deepEqual(result.proposal.contract.outcomes[0].covers, ['先做导出'])
})
