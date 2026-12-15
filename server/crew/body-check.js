import { engineBlockReason } from '../../shared/engine-readiness.js'

// 身体体检只读基座表示的可用性：装没装、登录没有。
// 可用性是表示的，不为每具身体发心跳或试跑一回合；没有这项信息就不下结论。
// 角色边界靠沙箱只读副本、租约工具面和回合门禁兜底，不按引擎挑角色。
export const bodyIssueOf = instance => (
  instance === undefined || instance === null
    ? ''
    : engineBlockReason(instance)
)

export const bodyIssueText = issues => issues
  .filter(item => item.issue !== '')
  // 原因里可能有英文（Agent、命令行），冒号把人和原因分开，读起来不黏。
  .map(item => `${item.member.name}：${item.issue}`)
  .join('；')
