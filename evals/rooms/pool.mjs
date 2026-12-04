// 有上限的并发池：结果按下标放回去，报告顺序不受完成顺序影响。
// 每间房自己建房、收尾；池子只控制同时在跑的间数。
export const pooledMap = async (items, limit, worker) => {
  const list = Array.isArray(items) ? items : []
  const results = new Array(list.length)
  const size = Math.max(1, Math.min(Number.isInteger(limit) ? limit : 1, Math.max(1, list.length)))
  let next = 0
  const run = async () => {
    while (true) {
      const index = next
      next += 1
      if (index >= list.length) return
      results[index] = await worker(list[index], index)
    }
  }
  await Promise.all(Array.from({ length: size }, () => run()))
  return results
}
