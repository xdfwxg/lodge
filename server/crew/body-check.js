import { engineBlockReason } from '../../shared/engine-readiness.js'
import { scopeRefusal } from '../../shared/engine-scope.js'

// 身体体检只读基座表示的可用性：装没装、登录没有。
// 可用性是表示的，不为每具身体发心跳或试跑一回合；没有这项信息就不下结论。
// 另外要问一句：这个引擎能按角色表达工具面吗？表达不了就不让这具身体上岗。
export const bodyIssueOf = (instance, member = null) => (
  instance === undefined || instance === null
    ? ''
    : engineBlockReason(instance) || scopeRefusal({
      instance,
      permissions: member?.permissions ?? {},
    })
)

export const bodyIssueText = issues => issues
  .filter(item => item.issue !== '')
  // 原因里可能有英文（Agent、命令行），冒号把人和原因分开，读起来不黏。
  .map(item => `${item.member.name}：${item.issue}`)
  .join('；')
