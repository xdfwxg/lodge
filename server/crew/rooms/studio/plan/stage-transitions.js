// 阶段转移的规则在 shared/stage-transitions.js：运行时和 reducer 读同一份。
// 收尾阶段的合并是 studio 的产品规则，由这层传入，不写进 shared。
import { FINAL_TITLE } from './stage-plan.js'
import { activateStage, passStage as genericPass, rewindTo } from '../../../../../shared/stage-transitions.js'

export { activateStage, rewindTo }

export const passStage = (round, stageIndex, options = {}) => genericPass(round, stageIndex, {
  mergeTrailing: true,
  finalTitle: FINAL_TITLE,
  ...options,
})
