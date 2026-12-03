// 远程扩展源（技能、插件、MCP）必须 pin 到具体版本：git 源写 40 位 commit，
// 任何远程源都可以改用内容 sha256。本地路径是仓库里的东西，不需要 pin。
// 这条规则只有一个判定处；导入器在把远程内容落盘/挂载之前调用它。
const REMOTE_SOURCE = /^(?:git\+|git@|https?:|npm:|github:|gitlab:)/i
const COMMIT = /#([0-9a-f]{40})$/i
const SHA256 = /^[0-9a-f]{64}$/i

export const isRemoteSource = source => (
  typeof source === 'string' && REMOTE_SOURCE.test(source.trim())
)

// 返回不能接受的原因；null 表示这个来源可以加载。
export const sourcePinProblem = ({ source, sha256 = '' } = {}) => {
  if (typeof source !== 'string' || source.trim() === '') return '来源为空'
  const value = source.trim()
  if (!isRemoteSource(value)) return null
  if (COMMIT.test(value)) return null
  if (SHA256.test(String(sha256).trim())) return null
  return '远程来源要 pin 到 40 位 commit（来源后写 #<commit>）或给出内容 sha256'
}

export const assertPinnedSource = descriptor => {
  const problem = sourcePinProblem(descriptor)
  if (problem !== null) throw new Error(`扩展来源没有 pin：${problem}`)
  return String(descriptor?.source ?? '').trim()
}
