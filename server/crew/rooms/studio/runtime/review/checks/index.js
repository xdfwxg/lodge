// 一次复核要过的规则，一条一个文件，按顺序跑。
// 每条返回 null（通过）或：
//   { replace: judgment }                         改写判定后继续
//   { flag, nudge, expire }                       需要催一次；催过的同一拍再犯就作废
// 加一条验收规则＝加一个文件 + 在这里排进顺序，不动主流程。
import { acceptanceCheck } from './acceptance.js'
import { visualCheck } from './visual.js'
import { outsideDiffCheck } from './outside-diff.js'
import { protectedFilesCheck } from './protected-files.js'
import { coverageCheck } from './coverage.js'
import { verifierScopeCheck } from './verifier-scope.js'
import { evidenceRefsCheck } from './evidence-refs.js'
import { proofFactsCheck } from './proof-facts.js'
import { proofRerunCheck } from './proof-rerun.js'
import { foreignReadsCheck } from './foreign-reads.js'
import { falsifyCheck } from './falsify.js'
import { outcomeProofsCheck } from './outcome-proofs.js'

export const REVIEW_CHECKS = Object.freeze([
  // 契约里写死的检查先跑：它红的时候，别的判定都不用谈。
  acceptanceCheck,
  // 空白渲染是平台亲眼看到的交付事实，比验收员的“通过”更硬。
  visualCheck,
  outsideDiffCheck,
  protectedFilesCheck,
  coverageCheck,
  verifierScopeCheck,
  evidenceRefsCheck,
  proofFactsCheck,
  proofRerunCheck,
  foreignReadsCheck,
  falsifyCheck,
  outcomeProofsCheck,
])
