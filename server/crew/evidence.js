// 房间里的证据只有一种读法：按这一步、这一种、这个 floor 找最新的一份。
// 调用方只说要什么，不再各自写一遍 `kind === 'evidence' && meta.stage === ...`。
export const isEvidence = message => message?.kind === 'evidence'
export const isResultEvidence = message => isEvidence(message) && message.meta?.kind === 'result'
export const evidenceStageOf = message => (Number.isInteger(message?.meta?.stage) ? message.meta.stage : 0)

const latestOf = (list, predicate) => {
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (predicate(list[index])) return list[index]
  }
  return undefined
}

const matches = (message, { result = false, kind = '', after = -1, where = null }) => (
  (!result || message.meta?.kind === 'result') &&
  (kind === '' || message.meta?.kind === kind) &&
  (message.seq ?? 0) > after &&
  (where === null || where(message))
)

export const evidenceView = (messages = []) => {
  const all = (Array.isArray(messages) ? messages : []).filter(isEvidence)
  const results = all.filter(message => message.meta?.kind === 'result')
  const forStageAll = (stage, options = {}) => all.filter(message => evidenceStageOf(message) === stage && matches(message, options))
  return {
    all,
    results,
    last: () => all.at(-1),
    has: predicate => all.some(predicate),
    latest: predicate => latestOf(all, predicate),
    forStageAll,
    forStage: (stage, options = {}) => latestOf(all, message => evidenceStageOf(message) === stage && matches(message, options)),
    resultForStage: (stage, options = {}) => latestOf(all, message => evidenceStageOf(message) === stage && matches(message, { ...options, result: true })),
  }
}
