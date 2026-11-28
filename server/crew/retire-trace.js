import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

// 临时排查：基座的成员和群会偶尔整批消失。每一次退役基座资源的调用都落一行，
// 带时间和调用点；查清根因后删掉这个文件和相关调用。
const traceFile = () => resolve(process.env.LODGE_TRACE_FILE ?? '.data/logs/retire.log')

export const traceRetire = (kind, detail = {}) => {
  // 单测会调用同一批退役函数；不把测试的调用混进真实排查日志。
  if (process.env.NODE_TEST_CONTEXT !== undefined) return
  try {
    const file = traceFile()
    mkdirSync(dirname(file), { recursive: true })
    const caller = (new Error('retire').stack ?? '')
      .split('\n')
      .slice(2, 5)
      .map(line => line.trim())
      .join(' <- ')
    appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), kind, ...detail, caller })}\n`)
  } catch {
    // 排查日志写不进去不能影响退役本身。
  }
}
