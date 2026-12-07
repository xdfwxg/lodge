// 完成门禁的唯一清单：check:done、check:ci、推送钩子和发版工作流都从这里派生，不再各写一份。
// 顺序就是这里的顺序；加一步只改这一份。每一步都是 package.json 里的脚本（可带参数）。
export const GATE_STEPS = Object.freeze([
  'test',
  // 静态查“用了没声明的名字”：这类错误只有走到失败分支才会炸，单测最容易漏。
  'check:undef',
  'check:unused',
  'check:deps',
  'check:facts',
  'check:base-vocab',
  'check:skills',
  'check:prompts',
  'test:ui',
  'smoke:electron',
  'check:docs',
  'check:acceptance',
  'check:regressions',
  'check:sandbox',
  'check:base',
  'eval:rooms -- --validate',
  'eval:long-task',
  'eval:history-bench',
])

// 拦截规则：只要判定不依赖真实模型、外部凭据或特定系统，就必须拦。
// 建议项只留给这三类；目前没有，所以每个步骤都拦——CI 绿就是真绿。
// 红过就降级成“提示”会把门禁变成装饰：先修，或者把步骤从清单里删掉。
export const ADVISORY_STEPS = Object.freeze(new Set([]))

export const isAdvisoryStep = step => ADVISORY_STEPS.has(String(step ?? '').split(' ')[0])
export const isBlockingStep = step => !isAdvisoryStep(step)

// 只在 macOS 上跑的步骤：CI 的 Linux job 跳过，macOS job 单独跑一遍。
export const MAC_ONLY = Object.freeze(new Set(['smoke:electron']))

export const gatesFor = ({ ci = false } = {}) => GATE_STEPS.filter(step => !(ci && MAC_ONLY.has(step.split(' ')[0])))

// CI 并行分组：test 和 base 两份合起来仍是 gatesFor({ ci: true }) 的完整清单。
// 分组只决定在哪台 runner 上跑，不改变“哪些步骤必须跑”。
const CI_BASE_STEPS = new Set(['check:base', 'check:sandbox'])
export const GATE_GROUPS = Object.freeze({
  test: Object.freeze(gatesFor({ ci: true }).filter(step => !CI_BASE_STEPS.has(step.split(' ')[0]))),
  base: Object.freeze(gatesFor({ ci: true }).filter(step => CI_BASE_STEPS.has(step.split(' ')[0]))),
})

export const gatesForGroup = ({ ci = false, group = null } = {}) => {
  const steps = gatesFor({ ci })
  if (group === null) return steps
  const selected = GATE_GROUPS[group]
  if (selected === undefined) throw new Error(`未知的门禁分组：${group}`)
  return steps.filter(step => selected.includes(step))
}

// 门禁真正会执行的脚本名（含脚本体里 `npm run X` 引用到的，递归几层足够）。
// 验收门禁拿它判断“矩阵里引用的测试会不会真的被跑到”，不再看“出现在某个 npm 脚本里”。
export const gateScripts = (scripts, { ci = false } = {}) => {
  const seen = new Set()
  const visit = (name, depth) => {
    if (seen.has(name) || depth > 4) return
    const command = scripts[name]
    if (typeof command !== 'string') return
    seen.add(name)
    for (const match of command.matchAll(/npm run ([\w:-]+)/g)) visit(match[1], depth + 1)
  }
  for (const step of gatesFor({ ci })) visit(step.split(' ')[0], 0)
  return seen
}
