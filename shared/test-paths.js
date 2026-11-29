// 哪些文件是测试：只有一处定义。计划期用它判断“测试能不能和实现分成两个包”，
// 验收期用它判断“既有测试被改了没有”。两处各写一份正则，迟早会给出不同答案。
const TEST_FILE = /(^|\/)(?:[^/]+\.(?:test|spec)\.[cm]?[jt]sx?|[^/]+_test\.(?:go|py|rb)|test_[^/]+\.py)$/i
const TEST_DIR = /(^|\/)(?:__tests__|tests?)\//i

export const normalizePath = value => String(value ?? '').trim().replaceAll('\\', '/').replace(/^\.\//, '')

export const isTestPath = value => {
  const path = normalizePath(value)
  return path !== '' && (TEST_DIR.test(path) || TEST_FILE.test(path))
}
