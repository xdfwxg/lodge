// 平台写给成员副本的门禁上下文（<工作副本>/.crew/gate-context.json）：
// 这一步要覆盖的契约要求、平台判不了的那几条、以及能亲眼看到的要求自带的例子。
// 验收员用它核对覆盖表（写错 clauseId 当场退回）；执行官用它交回前先跑一遍契约例子，
// 在还拿着代码的时候就把输出改对，而不是等复核判红、再把活推回规划师。
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { coverageClausesOf } from './coverage.js'
import { needsVerifierOf } from './proofs.js'

const examplesOf = outcome => (
  outcome?.acceptance?.kind === 'evidence' && Array.isArray(outcome.acceptance.examples)
    ? outcome.acceptance.examples
      .filter(item => typeof item?.input === 'string' && typeof item?.expect === 'string')
      .map(item => ({ input: item.input, expect: item.expect }))
    : []
)

// acceptance 传进来时（复核那一刻的检查结果），才带“平台判不了、要验收员亲手看”的标记。
export const gateContextOf = ({ room, stageIndex, acceptance = [] }) => {
  const results = Array.isArray(acceptance) ? acceptance : []
  const byId = new Map(results.map(item => [item.id, item]))
  return {
    stage: stageIndex,
    requirements: coverageClausesOf({ room, stageIndex }).map(outcome => {
      const examples = examplesOf(outcome)
      return {
        id: outcome.id,
        statement: outcome.statement,
        ...(results.length === 0 ? {} : { needsYou: needsVerifierOf(byId.get(outcome.id)) }),
        ...(examples.length === 0 ? {} : { examples }),
      }
    }),
  }
}

// 写不进去不拦派发/复核：返回 false 由调用方记一笔，别静默。
export const writeGateContext = ({ path, room, stageIndex, acceptance = [] }) => {
  if (typeof path !== 'string' || path === '') return false
  try {
    const dir = join(path, '.crew')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'gate-context.json'), JSON.stringify(gateContextOf({ room, stageIndex, acceptance })))
    return true
  } catch {
    return false
  }
}
