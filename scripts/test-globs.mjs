// 测试入口的唯一清单：npm test 用它收集文件，验收门禁用它判断矩阵链接是否会被跑到。
export const NODE_TEST_GLOBS = [
  'server/*.test.js',
  'shared/**/*.test.js',
  'scripts/*.test.mjs',
  'server/crew/**/*.test.js',
  'server/arena/**/*.test.js',
  'evals/rooms/*.test.js',
  'evals/execution-probe/*.test.js',
  'ui/src/**/*.test.js',
  'electron/**/*.test.js',
]

export const NODE_TEST_PATTERNS = [
  /^server\/[^/]+\.test\.js$/,
  /^shared\/(?:.+\/)?[^/]+\.test\.js$/,
  /^scripts\/[^/]+\.test\.mjs$/,
  /^server\/crew\/(?:.+\/)?[^/]+\.test\.js$/,
  /^server\/arena\/(?:.+\/)?[^/]+\.test\.js$/,
  /^evals\/rooms\/[^/]+\.test\.js$/,
  /^evals\/execution-probe\/[^/]+\.test\.js$/,
  /^ui\/src\/(?:.+\/)?[^/]+\.test\.js$/,
  /^electron\/(?:.+\/)?[^/]+\.test\.js$/,
]

export const E2E_SPEC_PATTERN = /^e2e\/[^/]+\.spec\.mjs$/

// 一段 test/ 的箭头函数体里只有空白或注释 = 这个测试什么都没断言。
// 门禁只检查“文件里有 test(”的话，空测试体照样算数；两边共用这一份判断。
export const emptyTestBodies = source => {
  const text = String(source)
  const bodies = [...text.matchAll(
    /\btest\s*\([\s\S]*?,\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>\s*\{([\s\S]*?)\n\s*\}\s*\)/g,
  )].map(match => match[1])
  // 单行写法 `test('x', () => {})` 上一条匹配不到，单独认。
  const inline = [...text.matchAll(/\btest\s*\([^\n]*?,\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>\s*\{\s*\}\s*\)/g)].length
  return [...bodies.filter(body => body.replace(/\/\/[^\n]*/g, '').trim() === ''), ...Array(inline).fill('')]
}
