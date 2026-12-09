// 只能人判断的视觉要求：复核提示、覆盖表、门禁和退回检查必须用同一份排除。
// 分类规则在 shared/contract.js；这里只负责把房间和阶段摆成它要的形状。
import { visualClauseIdsOf } from '../../../../../shared/contract.js'

export const humanVisualIdsOf = ({ room, stageIndex } = {}) => visualClauseIdsOf({
  plan: room?.plan ?? null,
  stage: room?.stages?.[stageIndex] ?? null,
  kind: 'judgment',
})
