// 一次复核结束，失败只有这几种事实，每种登记一个主人。
// 这张表是“谁修”的唯一出处：平台只产出事实，settle 只按主人分路。
// 加一种证明 = 在这里加一行事实，不去 settle 里加一个 if。
export const OWNER = Object.freeze({
  executor: 'executor',
  planner: 'planner',
  verifier: 'verifier',
  human: 'human',
  // 平台自己没跑成（执行端口拒绝、这台机器跑不了）：谁都不用改，等端口恢复。
  platform: 'platform',
})

export const REJECT_FACTS = Object.freeze({
  // 平台自己没跑成：没有主人的错，先停下等人或等端口恢复。
  'platform-fault': OWNER.platform,
  // 交付本身不成立：执行官能改。
  'check-red': OWNER.executor,
  'judgment-fail': OWNER.executor,
  'proof-red': OWNER.executor,
  'falsify-red': OWNER.executor,
  'binding-weak': OWNER.executor,
  // 平台渲染出来接近空白：视觉交付本身没做到，执行官能修。
  'visual-blank': OWNER.executor,
  // 契约漏了行为：只有契约的主人能改。
  'coverage-gap': OWNER.planner,
  // 契约自己矛盾：两条要求/例子互斥，交付不可能同时满足。再让执行官改也是白改。
  'contract-conflict': OWNER.planner,
  // 重做预算用完、合并冲突：规划师决定再重做一次还是交给人。
  'rework-budget': OWNER.planner,
})

// 这一拍落下的事实。只登记“是真的”，不在这里判断该谁修。
export const rejectionFactsOf = ({
  platformRejected = '',
  redAcceptance = false,
  judgmentFailed = false,
  gapCount = 0,
  conflictCount = 0,
  relay = 'rework',
  platformFault = false,
}) => [
  ...(platformFault ? ['platform-fault'] : []),
  ...(platformRejected === 'visual' ? ['visual-blank'] : []),
  ...(platformRejected !== '' && platformRejected !== 'visual' ? ['check-red'] : []),
  ...(redAcceptance ? ['check-red'] : []),
  ...(judgmentFailed ? ['judgment-fail'] : []),
  ...(gapCount > 0 ? ['coverage-gap'] : []),
  ...(conflictCount > 0 ? ['contract-conflict'] : []),
  ...(relay !== 'rework' ? ['rework-budget'] : []),
]

// 交付本身有问题先修交付（执行官）；只剩契约问题时才落到规划师。
// 唯一的例外是契约自己矛盾：红检查是矛盾的表现，执行官改不出同时满足两条要求的结果，
// 先由规划师改契约。覆盖缺口不算矛盾（检查红 + 缺口仍先修交付）。
export const ownerOfFacts = facts => {
  const list = Array.isArray(facts) ? facts : []
  const owners = list.map(kind => REJECT_FACTS[kind]).filter(Boolean)
  // 平台没跑成时先按平台处理：谁去返工都改不好执行端口。
  if (owners.includes(OWNER.platform)) return OWNER.platform
  if (list.includes('contract-conflict')) return OWNER.planner
  if (owners.includes(OWNER.executor)) return OWNER.executor
  if (owners.includes(OWNER.planner)) return OWNER.planner
  return OWNER.planner
}
