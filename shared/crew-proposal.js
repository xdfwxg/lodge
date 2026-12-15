// 规划师提交的“方案 + 队伍”只在这里归一化形状；模型是否存在、厂商是否独立、
// 工作区能不能并行，都由服务端再校验，不把 structuredContent 当授权。
import { MAX_EXAMPLE_FIELD, ambiguousExampleText, clauseIdOf, contractAmbiguousExampleOf, contractCoversProblemOf, contractExampleTooLongOf, contractVisualProblemOf, goalSentencesOf, normalizeContract, resolveGoalCovers } from './contract.js'
import { isProofPath } from './proof.js'
import { isTestPath } from './test-paths.js'
import { isVisualPath } from './artifact.js'

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const list = (value, max, each) => (Array.isArray(value) ? value.map(each).filter(item => item !== null).slice(0, max) : [])

// 目标、契约要求里点名的文件（带扩展名，或带目录）。带“不要/不改/禁止”的从句不算要求。
const NEGATED = /(不要|不改|禁止|别改|不得)/u
const PATH_TOKEN = /(?:\.\/)?[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]*[A-Za-z0-9_-]|\b[A-Za-z0-9_-]+\.(?:txt|md|json|js|mjs|cjs|ts|tsx|jsx|css|html|yml|yaml|toml|sh|py|rs|go|java|rb)\b/gu
const cleanPath = value => String(value).trim().replace(/^\.\//, '').replace(/[.,。；;]+$/u, '')
// 平台不替规划师把绝对路径改相对：写错路径是它的事，改也是它的事。
export const isAbsolutePath = value => /^([/\\]|~\/|[A-Za-z]:[\\/])/.test(String(value ?? ''))
// 视觉输入的唯一校验：必须是 inputs 的子集，而且确实是图片或 HTML。
// 建房入口和规划师提交读同一份，避免两条路各写一条规则、各说一句话。
export const visualInputsProblemOf = ({ inputs = [], visualInputs = [] } = {}) => {
  const stray = visualInputs.filter(path => !inputs.includes(path))
  if (stray.length > 0) {
    return `plan.visualInputs 里的这些文件没有写进 plan.inputs：${stray.join('、')}；视觉输入也要在 inputs 里，平台才能找到它`
  }
  const nonVisual = visualInputs.filter(path => !isVisualPath(path))
  if (nonVisual.length > 0) {
    return `plan.visualInputs 里这些不是图片或 HTML：${nonVisual.join('、')}；这里只放需要看图的输入`
  }
  return ''
}
export const pathsOf = value => {
  const found = []
  for (const clause of String(value ?? '').split(/[；;。\n]/u)) {
    if (clause.trim() === '' || NEGATED.test(clause)) continue
    for (const match of clause.matchAll(PATH_TOKEN)) {
      // 绝对路径是运行时输入/环境路径，不是仓库里的产出；不要把它当 plan.inputs 的候选。
      const before = match.index > 0 ? clause[match.index - 1] : ''
      if (before === '/' || before === '\\') continue
      const path = cleanPath(match[0])
      if (path !== '') found.push(path)
    }
  }
  return [...new Set(found)]
}
// 这一步写不写这个文件：包里的文件可以是文件，也可以是目录（按前缀放行）。
export const writesPath = (files, path) => [...files].some(file => (
  path === file || path.startsWith(`${file.replace(/\/+$/, '')}/`)
))

const stageOf = (raw, index) => {
  const title = text(raw?.title, 80)
  const deliverable = text(raw?.deliverable, 500)
  if (title === '' || deliverable === '') return null
  const clauseIds = list(raw?.clauseIds, 6, item => clauseIdOf(item)).filter(Boolean)
  if (clauseIds.length === 0) return null
  const packages = list(raw?.packages, 3, item => {
    const packageTitle = text(item?.title, 80)
    if (packageTitle === '') return null
    const files = list(item?.files, 12, file => text(file, 200)).filter(file => file !== '')
    const packageClauses = list(item?.clauseIds, 6, item => clauseIdOf(item)).filter(Boolean)
    return { title: packageTitle, files, clauseIds: [...new Set(packageClauses)], executor: text(item?.executor, 40) }
  })
  return {
    title,
    deliverable,
    clauseIds: [...new Set(clauseIds)],
    behavior: raw?.behavior === 'preserve' ? 'preserve' : 'change',
    ...(packages.length === 0 ? {} : { packages }),
    index,
  }
}

// 执行官由 id 定位、engine 开工：模型是引擎自己的身体，产品不选、不写、不验。
const executorOf = copy => {
  const id = text(copy?.id, 40)
  const engine = text(copy?.engine, 80)
  const name = text(copy?.name, 32)
  return { id, ...(name === '' ? {} : { name }), engine }
}

export const normalizeCrewProposal = (input, { goal = '' } = {}) => {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { error: '方案格式不对' }
  // 超长的例子在归一化时会被截断，截断后的命令平台照样会拿去跑——先拒，并说清怎么改。
  const tooLong = contractExampleTooLongOf(input.contract)
  if (tooLong !== null) {
    return { error: `契约要求「${tooLong.id}」的例子太长（${tooLong.field} ${tooLong.length} 字，上限 ${MAX_EXAMPLE_FIELD}）：把长命令写进仓库里的脚本，例子只调用它。` }
  }
  // covers 可以先填目标句子 id（g1、g2）：这里按提示里同一份切句还原成原句，再走逐字核对。
  const sentences = goalSentencesOf(goal)
  const contractInput = input.contract !== null && typeof input.contract === 'object' &&
    Array.isArray(input.contract.outcomes)
    ? {
      ...input.contract,
      outcomes: input.contract.outcomes.map(outcome => (
        outcome !== null && typeof outcome === 'object' && Array.isArray(outcome.covers)
          ? { ...outcome, covers: resolveGoalCovers({ covers: outcome.covers, sentences }) }
          : outcome
      )),
    }
    : input.contract
  const contract = normalizeContract(contractInput)
  if (contract === null) return { error: '方案里没有目标契约：写清可观察结果、边界、非目标和假设' }
  const visualProblem = contractVisualProblemOf(contract)
  if (visualProblem !== '') return { error: visualProblem }
  if (contract.boundaries.length === 0) return { error: '契约没有边界：写清这一步不能碰什么' }
  if (contract.nonGoals.length === 0) return { error: '契约没有非目标：写清这一步不做什么' }
  // 每条要求都要在动手前定下怎么算做到；没有验收方式的要求，执行官写什么都会被放过。
  const unchecked = contract.outcomes.find(item => item.acceptance === undefined)
  if (unchecked !== undefined) {
    return { error: `契约要求「${unchecked.id}」没有写怎么验收：加 acceptance——能亲眼看到的写 {kind:"evidence"}（执行官交回时会给一条命令，平台在起点和交付上各跑一次），只能人判断的写 {kind:"judgment",why}` }
  }
  // 能亲眼看到的要求要给一组例子：input 是平台会原样跑的命令，expect 是它应得的输出；
  // 一个走正常路径，其余挑边界。没有例子，“怎么算做到”只剩一句抽象的话，实现和检查会一起跑偏。
  const noExample = contract.outcomes.find(item => item.acceptance?.kind === 'evidence' && item.acceptance.examples === undefined)
  if (noExample !== undefined) {
    return { error: `契约要求「${noExample.id}」是能亲眼看到的，但没有给例子：acceptance 写成 {kind:"evidence", examples:[{input:"一条能原样重跑的命令", expect:"它应得的输出"}, {input:"一个边界输入", expect:"它应得的输出"}]}` }
  }
  // 例子要能区分“删除”和“替换成 -”；两种做法同结果的例子等于没有验收标准。
  const ambiguous = contractAmbiguousExampleOf(contract)
  if (ambiguous !== null) {
    return { error: `契约要求「${ambiguous.id}」的${ambiguousExampleText(ambiguous)}` }
  }
  if (goal !== '') {
    const coversProblem = contractCoversProblemOf(contract, goal)
    if (coversProblem !== '') return { error: coversProblem }
  }
  const rawStages = Array.isArray(input.plan?.stages) ? input.plan.stages : []
  if (rawStages.length > 3) return { error: '方案最多拆成 3 步' }
  const stages = []
  for (const [index, raw] of rawStages.entries()) {
    const rawPackages = Array.isArray(raw?.packages) ? raw.packages : []
    if (rawPackages.length > 3) return { error: `第 ${index + 1} 步最多 3 个工作包` }
    const stage = stageOf(raw, index)
    // 结构不合格就退回重写，不能悄悄丢掉这一阶段再按剩下的开工。
    if (stage === null) return { error: `第 ${index + 1} 个阶段缺名字、交付物或 clauseId` }
    const contractIds = new Set(contract.outcomes.map(item => item.id))
    const unknownStage = stage.clauseIds.filter(id => !contractIds.has(id))
    if (unknownStage.length > 0) {
      return { error: `第 ${index + 1} 个阶段引用了契约里没有的要求：${unknownStage.join('、')}` }
    }
    if (rawPackages.length === 0) {
      return { error: `第 ${index + 1} 步没有工作包：写清每个包要改的文件和负责的 clauseIds` }
    }
    if (stage.packages.length !== rawPackages.length) {
      return { error: `第 ${index + 1} 步有工作包缺名字` }
    }
    for (const [packageIndex, pkg] of stage.packages.entries()) {
      if (pkg.files.length === 0) {
        return { error: `第 ${index + 1} 步第 ${packageIndex + 1} 个工作包没有文件：每个包都要写清要改的文件，写边界才能生效` }
      }
      const absolute = pkg.files.filter(isAbsolutePath)
      if (absolute.length > 0) {
        return { error: `第 ${index + 1} 步第 ${packageIndex + 1} 个工作包写了绝对路径：${absolute.join('、')}。文件要写仓库根相对路径——执行官在自己的工作副本里没有规划师那条路径。` }
      }
      // 证明不是工作区文件：它由执行官在 submit_work 的 proof 字段交回。
      // 写进包会让规划师把“证明”当成一件产出，拆出一个只交证明的执行官，契约要求反而没人写。
      const claimedProof = pkg.files.filter(isProofPath)
      if (claimedProof.length > 0) {
        return { error: `第 ${index + 1} 步第 ${packageIndex + 1} 个工作包把证明写成了包里的文件：${claimedProof.join('、')}。证明不用规划：执行官交回时在 submit_work 的 proof 字段提交，平台在干净副本里跑；把证明从工作包里去掉，也不用为它单开一步。` }
      }
      if (pkg.clauseIds.length === 0) {
        return { error: `第 ${index + 1} 步第 ${packageIndex + 1} 个工作包没有 clauseIds：每条契约要求都要落到一个包` }
      }
      const unknown = pkg.clauseIds.filter(id => !stage.clauseIds.includes(id))
      if (unknown.length > 0) {
        return { error: `第 ${index + 1} 步的工作包引用了本阶段没有的要求：${unknown.join('、')}` }
      }
    }
    // 测试和它验的代码是同一件交付物：分两个包并行时，写测试的那位在自己的工作副本里
    // 看不到实现，只能去读别人的副本，被写边界拦停。合成一个包，一个人写完再跑测试。
    const testOnly = stage.packages.filter(pkg => pkg.files.every(isTestPath))
    const codePackages = stage.packages.filter(pkg => !pkg.files.every(isTestPath))
    if (testOnly.length > 0 && codePackages.length > 0) {
      return {
        error: `第 ${index + 1} 步把测试单独拆成了一个工作包：测试要对着同一步正在写的代码写，两个包并行时看不到实现。把测试文件并进写实现的包，测试和代码一起交。`,
      }
    }
    const packageClauses = new Set(stage.packages.flatMap(pkg => pkg.clauseIds))
    const uncovered = stage.clauseIds.filter(id => !packageClauses.has(id))
    if (uncovered.length > 0) {
      return { error: `第 ${index + 1} 步这些契约要求没有落到工作包：${uncovered.join('、')}` }
    }
    // 契约要求里点到的文件，要由写它的那一步来认领：一条要求放在还没写它的步骤里，
    // 执行商会照着“只改这些文件”不写它，验收员按契约判不通过，白跑一轮返工。
    const writesAt = at => new Set((Array.isArray(rawStages[at]?.packages) ? rawStages[at].packages : [])
      .flatMap(item => (Array.isArray(item?.files) ? item.files : []).map(file => cleanPath(text(file, 200))))
      .filter(Boolean))
    for (const clause of contract.outcomes) {
      if (!stage.clauseIds.includes(clause.id)) continue
      // 证明不属于任何一步的工作包；要求里提到它，不构成“这一步要写它”。
      for (const path of pathsOf(`${clause.statement}；${clause.observable}`).filter(item => !isProofPath(item))) {
        if (writesPath(writesAt(index), path)) continue
        const laterIndex = rawStages.findIndex((_other, at) => at > index && writesPath(writesAt(at), path))
        if (laterIndex >= 0) {
          return {
            error: `第 ${index + 1} 步的契约要求「${clause.id}」提到 ${path}，但这一步的工作包不写它，要到第 ${laterIndex + 1} 步才写；把这条要求挪到写出它的那一步，或在这一步的工作包里写上 ${path}`,
          }
        }
      }
    }
    stages.push(stage)
  }
  if (stages.length === 0) return { error: '方案里没有阶段；每个阶段要有交付物和至少一个 clauseId' }
  const clauseIds = new Set(contract.outcomes.map(item => item.id))
  const assigned = new Set(stages.flatMap(stage => stage.clauseIds))
  const unknown = [...assigned].filter(id => !clauseIds.has(id))
  if (unknown.length > 0) return { error: `阶段引用了契约里没有的要求：${unknown.join('、')}` }
  const missing = [...clauseIds].filter(id => !assigned.has(id))
  if (missing.length > 0) return { error: `契约要求没有分配到任何阶段：${missing.join('、')}` }
  // 依赖只能指向更早步骤的要求：阶段顺序就是执行顺序；同一步或更晚的依赖没有可执行的调度，
  // 先当契约错误退回，不让它变成一条没人执行的“等前一步”。
  const ownerStagesOf = clauseId => stages
    .map((stage, index) => (stage.clauseIds.includes(clauseId) ? index : null))
    .filter(index => index !== null)
  for (const outcome of contract.outcomes) {
    const dependsOn = Array.isArray(outcome.dependsOn) ? outcome.dependsOn : []
    if (dependsOn.length === 0) continue
    const myStages = ownerStagesOf(outcome.id)
    const myStage = myStages.length === 0 ? null : Math.min(...myStages)
    for (const dep of dependsOn) {
      if (!clauseIds.has(dep)) {
        return { error: `契约要求「${outcome.id}」依赖了不存在的要求「${dep}」` }
      }
      const depStages = ownerStagesOf(dep)
      if (myStage !== null && Math.max(...depStages) >= myStage) {
        return { error: `契约要求「${outcome.id}」在第 ${myStage + 1} 步，依赖的「${dep}」在第 ${Math.max(...depStages) + 1} 步；依赖只能指向更早的步骤` }
      }
    }
  }
  // done 是契约的投影，不再接受第二份 done 输入。
  const done = contract.outcomes.map(item => item.statement).slice(0, 6)
  // 读的文件由规划师点名，平台不去猜：目标里提到、又不在工作包里的路径，
  // 要么是这一步的产出（进包），要么是输入（写进 plan.inputs）。没有第三种。
  const inputs = list(input.plan?.inputs ?? [], 20, item => cleanPath(text(item, 200))).filter(Boolean)
  // 只读输入里需要看图的，单独点名；它必须是 inputs 的子集，平台才能同时找到路径和用途。
  const hasVisualInputs = Array.isArray(input.plan?.visualInputs)
  const visualInputs = list(input.plan?.visualInputs ?? [], 20, item => cleanPath(text(item, 200))).filter(Boolean)
  const visualInputsProblem = visualInputsProblemOf({ inputs, visualInputs })
  if (visualInputsProblem !== '') return { error: visualInputsProblem }
  const rawExecutors = Array.isArray(input.crew?.executors) ? input.crew.executors : []
  if (rawExecutors.length > 3) return { error: '执行官最多 3 位' }
  if (rawExecutors.length === 0) return { error: '队伍里没有执行官' }
  const executors = []
  const executorById = new Map()
  for (const raw of rawExecutors) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return { error: '执行官格式不对：每项写 id 和 engine' }
    }
    const member = executorOf(raw)
    if (member.id === '') return { error: '执行官缺 id：每位执行官要有唯一 id，工作包的 executor 引用它' }
    if (member.engine === '') return { error: '执行官缺 engine（写这台机器上的引擎名）' }
    const key = member.id.toLowerCase()
    if (executorById.has(key)) return { error: `执行官 id 重复：${member.id}` }
    executorById.set(key, member)
    executors.push(member)
  }
  // 验收员不在这里：开几位、开谁由平台按阶段结构派生——普通一位，高风险两位，
  // 优先和执行官不同厂商。规划师只决定谁干活，不替平台算检票规则。
  const names = executors.map(member => (member.name ?? '').toLowerCase()).filter(Boolean)
  if (new Set(names).size !== names.length) return { error: '成员名字不能重复' }
  // 每个工作包必须明确写谁来做；引用必须落在名单里，同一阶段一位执行官只能做一个包。
  const usedExecutors = new Set()
  for (const [stageIndex, stage] of stages.entries()) {
    const owners = new Map()
    for (const [packageIndex, pkg] of stage.packages.entries()) {
      const ref = text(pkg.executor, 40)
      if (ref === '') {
        return { error: `第 ${stageIndex + 1} 步第 ${packageIndex + 1} 个工作包没有 executor：写 crew.executors 里某位执行官的 id` }
      }
      const match = executorById.get(ref.toLowerCase())
      if (match === undefined) {
        return { error: `第 ${stageIndex + 1} 步第 ${packageIndex + 1} 个工作包引用了 crew.executors 里没有的执行官：${ref}` }
      }
      const key = match.id.toLowerCase()
      if (owners.has(key)) {
        return { error: `第 ${stageIndex + 1} 步有两个工作包都交给执行官 ${match.id}；同一阶段一位执行官只能做一个包` }
      }
      owners.set(key, match.id)
      usedExecutors.add(key)
      pkg.executor = match.id
    }
  }
  const unused = executors.filter(member => !usedExecutors.has(member.id.toLowerCase()))
  if (unused.length > 0) {
    return { error: `执行官 ${unused.map(member => member.id).join('、')} 没有分到任何工作包：删掉它，或在某个工作包里把 executor 写成它的 id` }
  }
  return {
    proposal: {
      why: text(input.why, 1000),
      assumptions: list(input.assumptions, 6, item => text(item, 300)).filter(Boolean),
      notDoing: list(input.notDoing, 6, item => text(item, 300)).filter(Boolean),
      contract,
      plan: {
        done,
        inputs,
        ...(hasVisualInputs ? { visualInputs } : {}),
        stages: stages.map(({ index, ...stage }) => stage),
      },
      crew: { executors },
    },
  }
}

// 阶段里显式写着的执行官（成员 id / 提案 id 都靠这三个字定位）。
export const packageExecutorsOf = stage => [...new Set(
  (Array.isArray(stage?.packages) ? stage.packages : [])
    .map(item => (typeof item?.executor === 'string' ? item.executor.trim() : ''))
    .filter(Boolean),
)]

// 单个阶段有多个工作包时按并行派发；顺序阶段仍走同一位或不同的执行官。
export const needsParallelOrchestration = stages => (Array.isArray(stages) ? stages : [])
  .some(stage => (Array.isArray(stage?.packages) ? stage.packages.length : 0) > 1)
