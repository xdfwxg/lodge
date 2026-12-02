// 完成门禁的唯一清单：check:done 和 check:ci 都从这里派生，不再各写一份。
// 顺序就是这里的顺序；加一步只改这一份。每一步都是 package.json 里的脚本（可带参数）。
export const GATE_STEPS = Object.freeze([
  'test',
  'check:unused',
  'check:deps',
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

// 拦截项只有两类：出过事的、出了事不可逆的。
// 其余步骤照跑、照报告，但失败不拦合并；发版前用 `check:done --strict` 全拦。
export const BLOCKING_STEPS = Object.freeze(new Set([
  'test',
  'check:base',
  'check:sandbox',
]))

export const isBlockingStep = step => BLOCKING_STEPS.has(String(step ?? '').split(' ')[0])

// 只在 macOS 上跑的步骤：CI 的 Linux job 跳过，macOS job 单独跑一遍。
export const MAC_ONLY = Object.freeze(new Set(['smoke:electron']))

export const gatesFor = ({ ci = false } = {}) => GATE_STEPS.filter(step => !(ci && MAC_ONLY.has(step.split(' ')[0])))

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
