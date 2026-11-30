// 合并只有两个界面事实：有冲突，或者没有。进行中和“已解决”不是界面状态，
// 由阶段和轮次自己表达；不再多造两个词。
export const MERGE_STATE = Object.freeze({
  NONE: 'none',
  CONFLICT: 'conflict',
})

export const mergeStateOf = (room, stage = null) => {
  const matches = value => value !== null && value !== undefined &&
    (stage === null || value.stage === stage)
  if (matches(room?.mergeConflict)) {
    return {
      state: MERGE_STATE.CONFLICT,
      stage: room.mergeConflict.stage,
      files: Array.isArray(room.mergeConflict.files) ? room.mergeConflict.files : [],
      versions: Array.isArray(room.mergeConflict.versions) ? room.mergeConflict.versions : [],
    }
  }
  return { state: MERGE_STATE.NONE, stage, files: [], versions: [] }
}
