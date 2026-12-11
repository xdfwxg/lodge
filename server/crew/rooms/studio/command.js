// 工作室状态变更只有一种命令信封：入口只填事实，转移门和派发器只读这一份。
// 来源（人/验收员/规划师/平台）和这一拍的 beat 属于命令本身，不再靠调用方另传参数；
// 少传一个字段就会把话说到别人头上，这是真房反复出现过的错。
export const COMMAND_SOURCE = Object.freeze({
  YOU: 'you',
  VERIFIER: 'verifier',
  PLANNER: 'planner',
  PLATFORM: 'platform',
})

const SOURCES = new Set(Object.values(COMMAND_SOURCE))
const sourceOf = value => (SOURCES.has(value) ? value : COMMAND_SOURCE.YOU)
const idOf = value => (typeof value === 'string' && value.trim() !== '' ? value.trim() : '')
const onlyOf = value => (Array.isArray(value)
  ? [...new Set(value.map(idOf).filter(id => id !== ''))]
  : [])
const beatOf = value => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null)

export const STUDIO_ACTION = Object.freeze({
  dispatch: 'dispatch',
})

export const studioCommandOf = ({
  action,
  stageIndex = null,
  source = COMMAND_SOURCE.YOU,
  actor = null,
  beat = null,
  params = {},
  payload = {},
} = {}) => {
  const origin = sourceOf(source)
  return {
    action: idOf(action),
    stageIndex: Number.isInteger(stageIndex) ? stageIndex : null,
    source: origin,
    actor: idOf(actor) || origin,
    beat: beatOf(beat),
    params: params !== null && typeof params === 'object' ? params : {},
    payload: payload !== null && typeof payload === 'object' ? payload : {},
  }
}

// 派发命令的稳定载荷：所有入口（人、验收员、规划师、平台、失败分支重派）都从这里生成。
export const dispatchCommandOf = ({
  stageIndex,
  rework = false,
  note = '',
  source = COMMAND_SOURCE.YOU,
  actor = null,
  only = null,
  beat = null,
  focusClauseIds = null,
  params = {},
} = {}) => {
  if (!Number.isInteger(stageIndex) || stageIndex < 0) {
    throw new Error('派发命令缺少阶段')
  }
  const command = studioCommandOf({ action: STUDIO_ACTION.dispatch, stageIndex, source, actor, beat, params })
  return {
    ...command,
    rework: rework === true,
    note: typeof note === 'string' ? note : '',
    only: onlyOf(only),
    // 返工只带还开着的要求；空列表表示按整步派发。
    focusClauseIds: onlyOf(focusClauseIds),
  }
}
