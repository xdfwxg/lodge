// 平台写给成员副本的门禁上下文（<工作副本>/.crew/gate-context.json）：
// 这一步要覆盖的契约要求、平台判不了的那几条、以及能亲眼看到的要求自带的例子。
// 验收员用它核对覆盖表（写错 clauseId 当场退回）；执行官用它把契约例子写进交回的检查，
// 在还拿着代码的时候就把输出改对，而不是等复核判红、再把活推回规划师。
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensureDirInside } from '../../../workspace/paths.js'
import { needsVerifierOf } from '../acceptance/proofs.js'
import { contractLimitsOf, taskPackageOf } from '../../../task-package.js'
import { sanitizeUntrusted } from '../../../../../shared/untrusted-text.js'
import { humanVisualIdsOf } from '../acceptance/human-visual.js'

const examplesOf = outcome => (
  outcome?.acceptance?.kind === 'evidence' && Array.isArray(outcome.acceptance.examples)
    ? outcome.acceptance.examples
      .filter(item => typeof item?.input === 'string' && typeof item?.expect === 'string')
      .map(item => ({ input: sanitizeUntrusted(item.input, 500), expect: sanitizeUntrusted(item.expect, 500) }))
    : []
)

const contractForGate = contract => {
  const limits = contractLimitsOf(contract)
  if (limits === null) return null
  return Object.fromEntries(
    Object.entries(limits).map(([key, list]) => [
      key,
      list.map(item => sanitizeUntrusted(String(item ?? ''), 300)).filter(item => item !== ''),
    ]),
  )
}

// acceptance 传进来时（复核那一刻的检查结果），才带“平台判不了、要验收员亲手看”的标记。
export const gateContextOf = ({ room, stageIndex, acceptance = [], claim = null, task = null, review = false }) => {
  const results = Array.isArray(acceptance) ? acceptance : []
  const byId = new Map(results.map(item => [item.id, item]))
  const pkg = task ?? taskPackageOf({ room, stageIndex })
  const contract = contractForGate(pkg.contract)
  // 返工只把还没过的要求写进先读文件；执行官的验收清单仍按整步待在任务包里。
  const focus = Array.isArray(pkg.focusClauseIds) && pkg.focusClauseIds.length > 0
    ? new Set(pkg.focusClauseIds)
    : null
  // 画面内容或美感由人看，不进验收员的覆盖表；门禁也不能把它算成 needsYou。
  const humanVisualIds = humanVisualIdsOf({ room, stageIndex })
  return {
    stage: stageIndex,
    ...(review === true ? { review: true } : {}),
    // 执行官的回合要读回：先认领下一步和打算改的文件，平台按这份清单校验。
    ...(claim === null ? {} : {
      claim: {
        files: Array.isArray(claim.files) ? claim.files : [],
        ...(Array.isArray(claim.outcomes)
          ? { outcomes: claim.outcomes.map(id => sanitizeUntrusted(String(id ?? ''), 40).trim()).filter(Boolean) }
          : {}),
        ...(typeof claim.dispatchId === 'string' && claim.dispatchId !== '' ? { dispatchId: claim.dispatchId } : {}),
      },
    }),
    ...(review === true ? {} : { proof: pkg.evidence.proof }),
    ...(review === true || contract === null ? {} : { contract }),
    // 能力也是这一步的事实：执行官的 gate-context 和验收员的复核信读同一份声明。
    // checkedAt 是这一回合的来源/时效，不参与任务身份。
    ...(pkg.environment?.capabilities === undefined
      ? {}
      : { environment: { capabilities: pkg.environment.capabilities, checkedAt: Date.now() } }),
    requirements: (Array.isArray(pkg.requirements) ? pkg.requirements : [])
      .filter(outcome => focus === null || typeof outcome === 'string' || focus.has(outcome?.id))
      .map(outcome => {
        if (typeof outcome === 'string') {
          return {
            id: '',
            statement: sanitizeUntrusted(outcome, 300),
            ...(results.length === 0 ? {} : { needsYou: needsVerifierOf(undefined) }),
          }
        }
        const examples = examplesOf(outcome)
        return {
          id: outcome.id,
          statement: sanitizeUntrusted(outcome.statement ?? '', 300),
          ...(Array.isArray(outcome.dependsOn) && outcome.dependsOn.length > 0
            ? { dependsOn: outcome.dependsOn.map(id => sanitizeUntrusted(String(id), 40)).filter(Boolean) }
            : {}),
          ...(humanVisualIds.has(outcome.id)
            ? { needsYou: false }
            : results.length === 0 ? {} : { needsYou: needsVerifierOf(byId.get(outcome.id)) }),
          ...(typeof outcome.acceptance?.kind === 'string' && outcome.acceptance.kind !== ''
            ? { acceptanceKind: outcome.acceptance.kind }
            : {}),
          ...(examples.length === 0 ? {} : { examples }),
        }
      }),
  }
}

// 写不进去不拦派发/复核：返回 false 由调用方记一笔，别静默。
export const writeGateContext = ({ path, room, stageIndex, acceptance = [], claim = null, task = null, review = false }) => {
  if (typeof path !== 'string' || path === '') return false
  try {
    // .crew 或文件本身可能被换成指到工作区外的软链：目录先验真实路径，文件先移除链接。
    const dir = ensureDirInside(path, join(path, '.crew'))
    // 新的派发就是新的一拍：旧的认领不能沿用到下一次。
    rmSync(join(dir, 'claim.json'), { force: true })
    const file = join(dir, 'gate-context.json')
    rmSync(file, { force: true })
    writeFileSync(file, JSON.stringify(gateContextOf({ room, stageIndex, acceptance, claim, task, review })))
    return true
  } catch {
    return false
  }
}
