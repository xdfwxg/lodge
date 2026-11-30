// 这一轮的“做到什么算完成”：可观察结果、边界、非目标和关键假设。
// 每条结果带一种验收方式：有人能亲眼看到的写 evidence，只能人判断的写理由。
// 命令由知道代码的执行官在交回时给；规划师只定“怎么算做到”，不猜代码里的命令。
const CONTRACT_VERSION = 1

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const list = (value, max, each) => (
  Array.isArray(value) ? value.map(each).filter(Boolean).slice(0, max) : []
)

// 契约 id 和阶段/工作包里的 clauseIds 用同一个归一化，避免 C1 与 c1 互相认不出。
export const clauseIdOf = value => text(value, 40).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')

// 覆盖表里的一条是不是在说这条要求：标点、空白、大小写都不算差别，互相包含也算。
// 判定工具和业务门禁共用这一份，谁也不再各写一个 matcher。
export const coverageKeyOf = value => String(value ?? '')
  .normalize('NFKC')
  .toLowerCase()
  .replace(/[\s`*_#~\-—–·.,，。；;：:!?！？、'"“”‘’()（）[\]【】{}「」《》<>/\\|]+/g, '')

export const coverageTextMatches = (entry, requirement) => {
  const item = coverageKeyOf(entry?.item)
  const target = coverageKeyOf(requirement)
  return item.length >= 2 && target.length >= 2 && (item.includes(target) || target.includes(item))
}

const idOf = (value, index) => {
  const slug = clauseIdOf(value)
  return slug === '' ? `o${index + 1}` : slug
}

// 一条结果怎么算做到：
// - evidence：能亲眼看到的结果；带一组「输入 → 输出」例子，平台逐条跑，执行官照它写检查，
//   验收员亲眼核对；至少一个走正常路径，其余挑边界（空串、标点、全角、下划线……）；
// - judgment：机器判不了，交给验收员按理由看。
// 例子由规划师给（他离目标最近），命令仍由执行官给（他离代码最近）。
export const MAX_EXAMPLES = 4
// 例子的 input 也是一条要原样跑的命令：200 字装不下一次像素比对或一条管道，
// 而截断后的命令平台照样会拿去跑，只会判出一个假的“没做到”。上限只留这一份。
export const MAX_EXAMPLE_FIELD = 500

const exampleOf = item => {
  const input = text(item?.input, MAX_EXAMPLE_FIELD)
  const expect = text(item?.expect, MAX_EXAMPLE_FIELD)
  return input === '' || expect === '' ? null : { input, expect }
}

// 超出上限的字段要由调用方当场拒收，而不是让归一化悄悄截断。
export const exampleTooLongOf = value => {
  const raw = Array.isArray(value?.examples)
    ? value.examples
    : (value?.example === undefined ? [] : [value.example])
  for (const item of raw) {
    for (const field of ['input', 'expect']) {
      const textValue = typeof item?.[field] === 'string' ? item[field].trim() : ''
      if (textValue.length > MAX_EXAMPLE_FIELD) return { field, length: textValue.length }
    }
  }
  return null
}

export const contractExampleTooLongOf = contract => {
  for (const outcome of Array.isArray(contract?.outcomes) ? contract.outcomes : []) {
    const tooLong = exampleTooLongOf(outcome?.acceptance)
    if (tooLong !== null) return { id: String(outcome?.id ?? ''), ...tooLong }
  }
  return null
}

// 真房：规划师写成 `contains "hello lodge"\nexit=0`——把“包含”当成平台语法，永远对不上。
// expect 必须是一条命令原样打出来的字，不是一句描述。
// 真房：规划师写了「…均存在」「退出码 0」，平台拿命令的输出去比，永远对不上，
// 于是把一份对的交付判成错的。这不是语义判断，是形状：描述句和状态说明一眼就能认出来。
// 只认明确写着“状态”的说法；不以句号收尾判——命令真的会打印中文句子（真房：检查输出就是
// “三张切片都在，尺寸正确。”），拿标点当证据会把一条对的例子判死。
const PROSE_EXPECT = /退出码|均存在|应该是|应该为|^期望[:：]?|^contains\s/i
export const proseExpectOf = expect => {
  const value = text(expect, 200)
  return value !== '' && PROSE_EXPECT.test(value) ? value : ''
}

// 只接受一种输出形状：examples 数组。输入容一个 example 单值（模型顺手写错时不必重排一轮），
// 归一化后一律是数组——平台、提示词、套件读到的都是同一份。
export const evidenceExamplesOf = value => {
  const raw = Array.isArray(value?.examples)
    ? value.examples
    : (value?.example === undefined ? [] : [value.example])
  const examples = raw.map(exampleOf).filter(Boolean).slice(0, MAX_EXAMPLES)
  return examples.length === 0 ? null : examples
}

// 换验收方式时，执行官交过的命令还算不算数：只有“从人判断改成要检查证明”才作废。
// 本来就是 evidence、只换了例子时旧命令照旧算数——例子由平台自己跑，命令管的是绑定这次改动，
// 两件事不互相作废，不然改一个写错的例子会白让执行官再交一轮检查。
export const invalidatesChecks = (before, after) =>
  after?.kind === 'evidence' && before?.kind !== 'evidence'

const acceptanceOf = value => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  if (value.kind === 'evidence') {
    const examples = evidenceExamplesOf(value)
    return examples === null ? { kind: 'evidence' } : { kind: 'evidence', examples }
  }
  if (value.kind === 'judgment') {
    const why = text(value.why, 300)
    return why === '' ? null : { kind: 'judgment', why }
  }
  return null
}

export const normalizeContract = value => {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object' || Array.isArray(value)) return null
  const outcomes = []
  const used = new Set()
  for (const [index, item] of (Array.isArray(value.outcomes) ? value.outcomes : []).entries()) {
    if (item === null || typeof item !== 'object') continue
    const statement = text(item.statement, 300)
    const observable = text(item.observable, 300)
    if (statement === '' || observable === '') continue
    let id = idOf(item.id, index)
    while (used.has(id)) id = `${id}-${index + 1}`
    used.add(id)
    const acceptance = acceptanceOf(item.acceptance)
    outcomes.push({ id, statement, observable, ...(acceptance === null ? {} : { acceptance }) })
    if (outcomes.length >= 6) break
  }
  if (outcomes.length === 0) return null
  return {
    version: CONTRACT_VERSION,
    outcomes,
    boundaries: list(value.boundaries, 6, item => text(item, 300)).filter(Boolean),
    nonGoals: list(value.nonGoals, 6, item => text(item, 300)).filter(Boolean),
    assumptions: list(value.assumptions, 6, item => text(item, 300)).filter(Boolean),
  }
}
