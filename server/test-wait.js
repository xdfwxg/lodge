// 单测里的“等一等”：同一个事实（引擎到基座只有一条流）在多个测试里观察，
// 等法只留一份。等的是条件成立，不是固定睡多久——合并窗口长短改了，测试不用跟着改。
export const waitFor = async (predicate, { timeoutMs = 2_000, stepMs = 10 } = {}) => {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${timeoutMs}ms 内条件没有成立`)
    await new Promise(resolve => setTimeout(resolve, stepMs))
  }
}
