// 每种待办在两种预算下的说法：侧栏行里短，岛上可以是一句。状态词表从这张表派生，
// 同一个理由只有一处叫法（以前行和岛各维护一张表，“额度用完 / 额度用完了”就是这么漂的）。
export const NEED_WORD = Object.freeze({
  decision: Object.freeze({ row: '待拍板', island: '等你决定' }),
  question: Object.freeze({ row: '待回答', island: '待回答' }),
  approval: Object.freeze({ row: '待确认', island: '待确认' }),
  blocked: Object.freeze({ row: '停住了', island: '停住了' }),
  rework: Object.freeze({ row: '待重做', island: '待重做' }),
  merge: Object.freeze({ row: '合并冲突', island: '合并冲突' }),
  parallel: Object.freeze({ row: '卡住了', island: '卡住了' }),
  'review-timeout': Object.freeze({ row: '验收没完成', island: '验收没完成' }),
  stalled: Object.freeze({ row: '停住了', island: '停住了' }),
  connection: Object.freeze({ row: '连接断了', island: '连接断了' }),
  mcp: Object.freeze({ row: '连接中断', island: '连接中断' }),
  budget: Object.freeze({ row: '额度用完', island: '额度用完了' }),
  error: Object.freeze({ row: '没做成', island: '没做成' }),
  result: Object.freeze({ row: '看结果', island: '看结果' }),
  signoff: Object.freeze({ row: '验收通过', island: '验收通过' }),
  review: Object.freeze({ row: '验收员在看', island: '验收员在看' }),
  idle: Object.freeze({ row: '可以继续', island: '可以继续' }),
})

export const needWord = (kind, surface = 'island') => {
  const entry = NEED_WORD[kind]
  if (entry === undefined) return null
  return entry[surface] ?? entry.island
}

// 缺事实的通知：事实用普通人能读的名字，不说内部键；下一步按谁来补说清。
// 这里只管文案，事实归属和检查仍由 studio/plan/turn-facts.js 决定。
export const FACT_LABEL = Object.freeze({
  goal: '目标原话',
  stage: '阶段信息',
  contract: '要求',
  contractRevision: '要求版本',
  acceptance: '验收要求',
  workPackage: '工作范围',
  environment: '工作环境',
  delivery: '交付结果',
  trigger: '这次判定的原因',
  testChanges: '测试改动',
  kind: '回合类型',
})

export const missingFactsLabelOf = (missing = []) => (
  (Array.isArray(missing) ? missing : [])
    .map(key => FACT_LABEL[key] ?? '一项内容')
    .join('、')
)

export const FACTS_ASK = Object.freeze({
  user: '目标补齐后继续。',
  planner: '规划师补上这一版要求后继续。',
  platform: '平台会先记录，补齐后再发。',
})

export const factsAskTextOf = owner => FACTS_ASK[owner] ?? FACTS_ASK.platform

// 房间自己的状态词：与待办无关的那几个。界面只从这里转出，不再自己维护一张表。
export const ROOM_STATE_WORD = Object.freeze({
  idle: '空闲中',
  active: '进行中',
  paused: '已暂停',
  stopped: '已停止',
  archived: '已归档',
})

export const CHAT_STATE_WORD = Object.freeze({
  selecting: '正在请人',
  running: '正在聊',
  summarizing: '正在收一下',
  concluded: '聊到这儿了',
  idle: '还没开始聊',
  paused: '已暂停',
  stopped: '已停止',
  archived: '已归档',
})

// 岛上专用的三种说法：没有别的界面要这几句。
export const ISLAND_WORD = Object.freeze({
  waiting: '等你决定',
  paused: '已暂停，随时接着聊',
  interrupted: '这一轮停下了',
})

export const DELIVERED_WORD = '已交付'

// 目标跨轮之后的四种说法：历史里同一目标下的一组轮次用它。
export const GOAL_STATE_WORD = Object.freeze({
  open: '进行中',
  done: DELIVERED_WORD,
  blocked: '未完成',
  cancelled: '已作废',
})

const STATE_WORDS = Object.freeze([...new Set([
  '待处理',
  ...Object.values(ROOM_STATE_WORD),
  ...Object.values(CHAT_STATE_WORD),
  ...Object.values(ISLAND_WORD),
  ...Object.values(GOAL_STATE_WORD),
  DELIVERED_WORD,
])])

// 用户能看到的词只有这一套：状态词 + 每种待办的两种说法，去重后一份。
export const STATUS_LABELS = Object.freeze([...new Set([
  ...STATE_WORDS,
  ...Object.values(NEED_WORD).flatMap(entry => [entry.row, entry.island]),
])])

// 主界面不出现的内部词。中文按包含匹配，英文按整词匹配。
// 验收机器的词（契约、证据、证明、探针、覆盖缺口）只在 停 / 交回 / 判定 三处，
// 而且在那三处也要说成人话；把它们放进来，是让泄漏在门禁上过不去。
const CJK_TERMS = ['席位', '引擎', '基座', '产物', '返工', '审批', '编排', '契约', '证据', '证明', '探针', '覆盖缺口', '覆盖表', '写边界']
const LATIN_TERMS = ['MCP', 'worktree', 'diff', 'commit', 'verdict', 'gate', 'runtime', 'adapter', 'schema', 'coverage', 'probe', 'payload', 'turnId', 'assignment', 'evidence', 'proof', 'contract']

// 状态位不是第二人称通知。
const BANNED_PATTERNS = [/需要你/, /该你了/, /请处理/]
// 角色用系统腔替房间宣布状态；房间怎么结束不归角色说。
const SYSTEM_TALK = [/本轮(?:[^。！？\n]{0,6})?结束/]

const latinWord = term => new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)

export const copyIssueOf = value => {
  const text = String(value ?? '')
  for (const pattern of BANNED_PATTERNS) {
    if (pattern.test(text)) return `第二人称状态：${pattern.source}`
  }
  for (const pattern of SYSTEM_TALK) {
    if (pattern.test(text)) return `系统腔：${pattern.source}`
  }
  for (const term of CJK_TERMS) {
    if (text.includes(term)) return `内部词：${term}`
  }
  for (const term of LATIN_TERMS) {
    if (latinWord(term).test(text)) return `内部词：${term}`
  }
  return null
}

// 模板里的表达式不是文案，检查前先去掉。
export const stripExpressions = value => {
  let out = ''
  let depth = 0
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]
    if (depth === 0 && char === '$' && value[index + 1] === '{') {
      depth = 1
      index += 1
      continue
    }
    if (depth > 0) {
      if (char === '{') depth += 1
      else if (char === '}') depth -= 1
      continue
    }
    out += char
  }
  return out
}

const hasCjk = value => /[一-鿿]/.test(value)

// 从源码里取用户能看到的字符串：带中文的引号字符串、JSX 文本、指定的字段（如 text:）。
export const copyStringsInSource = (source, { jsxText = false, fields = [], quoted = true } = {}) => {
  const withoutBlocks = String(source).replace(/\/\*[\s\S]*?\*\//g, block => block.replace(/[^\n]/g, ''))
  const found = []
  withoutBlocks.split('\n').forEach((line, index) => {
    if (/^\s*(\/\/|\*)/.test(line)) return
    const values = []
    if (quoted) {
      for (const match of line.matchAll(/['"`]([^'"`\n]*[一-鿿][^'"`\n]*)['"`]/g)) values.push(match[1])
    }
    if (jsxText) {
      for (const match of line.matchAll(/>\s*([^<>{}]*[A-Za-z一-鿿][^<>{}]*)\s*</g)) values.push(match[1].trim())
    }
    for (const field of fields) {
      const pattern = new RegExp(`${field}:\\s*(['"\`])([^'"\`\\n]*[一-鿿][^'"\`\\n]*)\\1`, 'g')
      for (const match of line.matchAll(pattern)) values.push(match[2])
    }
    for (const value of values) {
      const text = stripExpressions(value).trim()
      if (text === '' || !hasCjk(text)) continue
      found.push({ line: index + 1, text })
    }
  })
  return found
}
