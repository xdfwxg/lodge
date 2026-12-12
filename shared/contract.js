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
// 例子是验收员判断“算不算做到”的尺子：目标说删除，例子必须让删除和替换产生不同结果，
// 否则例子会悄悄把实现引到另一种语义上。
export const CONTRACT_EXAMPLE_RULE = '例子必须能从要求原话直接推出：目标说“删掉/去掉 X”，就举 X 被删掉、结果里不再出现 X 的例子，不能用别的字符顶替；不要只举 X 紧挨空格、删除和替换成 - 结果相同的例子。'
// 例子的 input 也是一条要原样跑的命令：200 字装不下一次像素比对或一条管道，
// 而截断后的命令平台照样会拿去跑，只会判出一个假的“没做到”。上限只留这一份。
export const MAX_EXAMPLE_FIELD = 500
// 目标引用：每条要求把它接住的目标原话逐字抄进来。平台只做子串核对，
// 不做语义理解——它防的是漏句和凭空加要求，不替规划师判断“理解对不对”。
export const MAX_COVERS = 3
export const MAX_COVER_CHARS = 300
export const CONTRACT_COVERS_RULE = '每条要求带 covers：填目标句子 id（g1、g2）或原句，平台按原文核对。'

// 目标按句读：规划提示给出带 id 的句子，covers 可以只填 id，平台在归一化时还原成原句。
// 句子切法和目标覆盖共用一份，避免提示里的 g1 和校验里的 g1 不是同一句。
export const GOAL_SENTENCE_SPLIT = /[。；;！？!?\n]+/u
export const goalSentencesOf = goal => String(goal ?? '')
  .split(GOAL_SENTENCE_SPLIT)
  .map(sentence => sentence.trim())
  .filter(sentence => coverageKeyOf(sentence).length >= 2)

export const resolveGoalCovers = ({ covers = [], sentences = [] } = {}) => (Array.isArray(covers) ? covers : [])
  .map(cover => {
    const raw = String(cover ?? '').trim()
    const match = /^g(\d+)$/i.exec(raw)
    if (match === null) return raw
    return sentences[Number(match[1]) - 1] ?? raw
  })
  .filter(cover => cover !== '')

// 提示词里的目标逐句标 id：不复制一份句子清单，只在原句前加 [g1]。
// 这样规划师可以直接填 id，提示长度只多几个字符，目标原文一个字不改。
export const goalWithSentenceIdsOf = goal => {
  const raw = String(goal ?? '')
  if (raw.trim() === '') return raw
  const sentences = goalSentencesOf(raw)
  if (sentences.length === 0) return raw
  let out = raw
  let from = 0
  for (const [index, sentence] of sentences.entries()) {
    const at = out.indexOf(sentence, from)
    if (at < 0) continue
    const marker = `[g${index + 1}] `
    out = `${out.slice(0, at)}${marker}${out.slice(at)}`
    from = at + marker.length + sentence.length
  }
  return out
}

export const MAX_DEPENDS_ON = 4

// 要求之间的先后依赖：只存契约 id；指向自己、指向不存在的、跨到更晚步骤的，
// 在提案校验里拒绝。依赖不是调度器：它先是一条可核对的事实。
const dependsOnOf = value => [...new Set(
  (Array.isArray(value) ? value : [])
    .map(clauseIdOf)
    .filter(id => id !== ''),
)].slice(0, MAX_DEPENDS_ON)

const coversOf = value => (Array.isArray(value) ? value : [])
  .map(item => text(item, MAX_COVER_CHARS))
  .filter(item => item !== '')
  .slice(0, MAX_COVERS)

const coverKeyOf = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, '')

// 新契约的引用必须能在目标原文里逐字找到；老契约没有 covers，不在这里补写。
export const contractCoversProblemOf = (contract, goal) => {
  const goalKey = coverKeyOf(goal)
  if (goalKey === '') return ''
  for (const outcome of Array.isArray(contract?.outcomes) ? contract.outcomes : []) {
    const covers = Array.isArray(outcome?.covers) ? outcome.covers : []
    if (covers.length === 0) {
      return `契约要求「${outcome.id}」没有引用目标原文：加 covers，填目标句子 id（g1、g2）或原样抄那一句（1–3 句，不改写、不补写）。`
    }
    const invented = covers.find(quote => {
      const key = coverKeyOf(quote)
      return key.length < 2 || !goalKey.includes(key)
    })
    if (invented !== undefined) {
      return `契约要求「${outcome.id}」的 covers 有一句在目标里找不到：「${invented}」。填目标句子 id（g1、g2）或原样抄目标里的句子；一个 cover 只抄连续的一段，中间跳过别的句子时拆成多条 covers。`
    }
  }
  return ''
}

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

// Lodge.md 的规则不是提示词：目标说删除时，一个例子如果“删掉标点”和“换成 -”得到同一个期望，
// 它就区分不了两种语义，不能当验收标准。
// 只判纯分隔符变换（字母/数字/汉字序列一致）；逐段看两个字母串之间的分隔：
// 一段里既有空格又有别的标点、而期望这里是一个 -，就是删除与替换同结果的例子。
const isWordChar = ch => /[\p{L}\p{N}]/u.test(ch)

const letterGapsOf = value => {
  const letters = []
  const gaps = []
  let gap = ''
  let inRun = false
  for (const ch of String(value ?? '').normalize('NFKC')) {
    if (isWordChar(ch)) {
      if (!inRun) {
        letters.push(ch)
        if (letters.length > 1) gaps.push(gap)
      } else {
        letters[letters.length - 1] += ch
      }
      inRun = true
      gap = ''
      continue
    }
    inRun = false
    gap += ch
  }
  return { letters: letters.map(item => item.toLowerCase()), gaps }
}

export const ambiguousExampleOf = ({ input, expect } = {}) => {
  const from = typeof input === 'string' ? input : ''
  const to = typeof expect === 'string' ? expect : ''
  if (from === '' || to === '') return null
  const a = letterGapsOf(from)
  const b = letterGapsOf(to)
  // 不是逐字符的分隔符变换（大小写之外还改了字、或删到字母粘在一起）：不在这里猜。
  if (a.letters.length === 0 || a.letters.join('\u0000') !== b.letters.join('\u0000')) return null
  if (a.gaps.length !== b.gaps.length) return null
  for (let at = 0; at < a.gaps.length; at += 1) {
    const run = a.gaps[at]
    const out = b.gaps[at]
    // 期望这里没有 -：标点只能是被删掉的，没有歧义。
    if (!out.includes('-')) continue
    const space = /\s/.test(run)
    // 既不是空格也不是 - 的标点。
    const punct = /[^\s-]/.test(run)
    if (space && punct) return { input: from.trim(), expect: to.trim() }
  }
  return null
}

// 契约里第一条“区分不了删除和替换”的例子；没有就返回 null。
export const contractAmbiguousExampleOf = contract => {
  for (const outcome of Array.isArray(contract?.outcomes) ? contract.outcomes : []) {
    for (const example of outcome?.acceptance?.examples ?? []) {
      const hit = ambiguousExampleOf(example)
      if (hit !== null) return { id: String(outcome?.id ?? ''), ...hit }
    }
  }
  return null
}

export const ambiguousExampleText = hit => (
  `例子「${hit.input}」→「${hit.expect}」区分不了“删掉”和“换成 -”：标点和空格挨在一起，两种做法会得到同一个结果。换一个标点不紧挨空格的输入，让两种做法产生不同结果。`
)

// 这一阶段哪些 clause 是视觉结果；kind 用来只取“机器判客观”或“人判主观”的那一组。
// 契约是唯一真相：平台、验收提示、覆盖表和交付卡都读这一份。
export const visualClauseIdsOf = ({ plan = null, stage = null, kind = null } = {}) => {
  const ids = new Set()
  if (stage === null || stage === undefined) return ids
  const outcomes = Array.isArray(plan?.contract?.outcomes) ? plan.contract.outcomes : []
  const acceptanceById = new Map(outcomes
    .map(item => [item?.id, item?.acceptance])
    .filter(([id, acceptance]) => typeof id === 'string' && id !== '' && acceptance !== null && typeof acceptance === 'object'))
  const mark = clauseIds => {
    for (const id of clauseIds) {
      const acceptance = acceptanceById.get(id)
      if (acceptance?.visual === true && (kind === null || acceptance.kind === kind)) ids.add(id)
    }
  }
  mark(Array.isArray(stage?.clauseIds) ? stage.clauseIds : [])
  for (const pkg of Array.isArray(stage?.packages) ? stage.packages : []) {
    mark(Array.isArray(pkg?.clauseIds) ? pkg.clauseIds : [])
  }
  return ids
}

// visual 要么整份契约都写，要么整份都不写（旧契约）。只写一半会让“没写”被当成“不是视觉”。
export const contractVisualProblemOf = contract => {
  const outcomes = Array.isArray(contract?.outcomes) ? contract.outcomes : []
  const declared = outcomes.filter(outcome => typeof outcome?.acceptance?.visual === 'boolean').length
  if (declared === 0 || declared === outcomes.length) return ''
  return '每条 acceptance 都要写 visual：图或渲染结果上判断写 true，文字或检查就够写 false；不要只写一部分'
}

export const contractExampleTooLongOf = contract => {
  for (const outcome of Array.isArray(contract?.outcomes) ? contract.outcomes : []) {
    const tooLong = exampleTooLongOf(outcome?.acceptance)
    if (tooLong !== null) return { id: String(outcome?.id ?? ''), ...tooLong }
  }
  return null
}

// 平台不判 expect 的“文字像不像输出”——那是替执行这一步的 agent 做它的判断。对不上由运行事实回答：
// 平台原样跑这条命令，把期望和实际一起摆出来，由契约的主人决定改哪边。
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
  // 这个结果要不要看渲染图，由规划师在契约里声明；visual 配合 kind 决定谁来看：
  // evidence 是平台能客观检查的部分，judgment 是画面内容或美感，交给人。
  const visual = typeof value.visual === 'boolean' ? value.visual : undefined
  if (value.kind === 'evidence') {
    const examples = evidenceExamplesOf(value)
    return {
      kind: 'evidence',
      ...(visual === undefined ? {} : { visual }),
      ...(examples === null ? {} : { examples }),
    }
  }
  if (value.kind === 'judgment') {
    const why = text(value.why, 300)
    return why === '' ? null : { kind: 'judgment', why, ...(visual === undefined ? {} : { visual }) }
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
    const covers = coversOf(item.covers)
    const dependsOn = dependsOnOf(item.dependsOn).filter(dep => dep !== id)
    outcomes.push({
      id,
      statement,
      observable,
      ...(covers.length === 0 ? {} : { covers }),
      ...(dependsOn.length === 0 ? {} : { dependsOn }),
      ...(acceptance === null ? {} : { acceptance }),
    })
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
