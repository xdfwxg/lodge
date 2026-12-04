// 验收矩阵里“自动用例”的引用只从表格行里取。
// 正文提到某个文件名是在讲历史，不是在声称覆盖；把正文也算成覆盖声明，
// 门禁就会因为措辞变化假红（真事：2026-12-04 的最近真实运行写了 `review-flow.test.js`）。
export const LINKED_TEST = /\.(?:test|spec)\.(?:js|mjs)$/

export const linkedTests = text => {
  const found = new Set()
  for (const line of String(text).split('\n')) {
    if (!line.trimStart().startsWith('|')) continue
    for (const match of line.matchAll(/`([^`]+)`/g)) {
      const name = match[1].trim()
      if (LINKED_TEST.test(name)) found.add(name)
    }
  }
  return [...found]
}

// 矩阵里的用例必须写仓库相对路径：只写文件名时，门禁会按仓库根去找，
// 报“missing”，真正的错误（少了路径）反而藏起来了。
export const bareTestNames = tests => tests.filter(name => !name.includes('/'))
