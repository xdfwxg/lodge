import { INTERNAL_PROMPT_MARKER } from '../../../../../internal-prompts.js'
import { coverageClausesOf } from '../../../acceptance/coverage.js'
import { humanVisualIdsOf } from '../../../acceptance/human-visual.js'

const said = clause => `[${clause.id}] ${clause.statement}`
const why = clause => (clause.acceptance?.kind === 'judgment'
  ? `（怎么判：${clause.acceptance.why}）`
  : clause.acceptance?.examples === undefined
    ? ''
    : `（契约给的例子：${clause.acceptance.examples.map(example => `${example.input} → ${example.expect}`).join('；')}）`)
// judgments 只装“只能人判断”的契约要求；带例子的 evidence 要求由 coverage 逐条写，
// 不在这里再要一份 judgment。两者混用会让提示让写 coverage、门却要 judgments。
const needsJudgment = clause => clause.acceptance?.kind === 'judgment'

// 验收员的职责只有两件事，平台按结构检查，不靠提示词自觉：
// 1. 契约里只能人判断的要求，逐条给 pass/fail + 证据；
// 2. 检查覆盖不到的要求，写进 coverageGaps（不是“实现不对”）。
// 退回必须落在 judgments 的 fail、coverageGaps、contractConflicts，或一条带 check 的 blocker/major 上。
export const verifierScopeCheck = ({ pending, judgment, room }) => {
  if (typeof judgment.platformRejected === 'string' && judgment.platformRejected !== '') return null
  const clauses = coverageClausesOf({ room, stageIndex: pending.stage })
  // 老房间没有 acceptance：这份结构不适用，交给原来的检查。
  if (!clauses.some(clause => clause.acceptance !== undefined)) return null
  // 视觉结果里只能人判断的那部分由人看过再定，验收员不替人签这个字；
  // 这里必须和复核提示、覆盖表用同一份排除，否则提示让它别判、门却要求它判。
  const humanVisualIds = humanVisualIdsOf({ room, stageIndex: pending.stage })
  const judgments = Array.isArray(judgment.judgments) ? judgment.judgments : []
  const gaps = Array.isArray(judgment.coverageGaps) ? judgment.coverageGaps : []
  const conflicts = Array.isArray(judgment.contractConflicts) ? judgment.contractConflicts : []
  const judged = new Map(judgments.map(item => [item.clauseId, item]))

  if (judgment.decision === 'pass') {
    if (gaps.length > 0) {
      return {
        flag: 'scopeGapsNudged',
        nudge: [
          '你在 coverageGaps 里写了覆盖缺口，那就不能判通过。',
          ...gaps.map(gap => `- ${gap.clauseId}：${gap.why}`),
          '把缺口对应的要求判不通过，或先让检查补齐；通过时 coverageGaps 必须为空。',
          INTERNAL_PROMPT_MARKER,
        ].join('\n'),
        expire: '验收判定和覆盖缺口互相矛盾，这一轮仍未通过。',
      }
    }
    const missing = clauses
      .filter(clause => needsJudgment(clause) && !humanVisualIds.has(clause.id))
      .filter(clause => judged.get(clause.id)?.decision !== 'pass')
    if (missing.length > 0) {
      return {
        flag: 'judgmentsNudged',
        nudge: [
          '这些要求还没有逐条给结论（pass/fail + 证据）：',
          ...missing.map(clause => `- ${said(clause)}${why(clause)}`),
          '补进 submit_verdict 的 judgments；有例子的把亲手跑出来的结果写进 evidence，通过时每一条都必须是 pass。',
          INTERNAL_PROMPT_MARKER,
        ].join('\n'),
        expire: '验收员没有逐条判断这些要求，这一轮仍未通过。',
      }
    }
    return null
  }

  // 退回必须落在契约上：平台跑红的契约检查、judgment 要求判不通过、覆盖缺口或契约矛盾
  //（后两者是契约问题，交规划师）。
  // 验收员自己新想出来的用例不是判据——这一轮真实房就是被它挡住的（“tab 该删”“假名该删”，契约里没这两条）。
  // 它认为契约漏了行为，写 coverageGaps；认为两条要求互斥，写 contractConflicts。
  const red = (Array.isArray(pending.acceptance) ? pending.acceptance : []).some(item => item?.status !== 'passed')
  if (red) return null
  if (judgments.some(item => item.decision === 'fail') || gaps.length > 0 || conflicts.length > 0) return null

  return {
    flag: 'scopeNudged',
    nudge: [
      '退回没有落到具体的地方。你的职责只有两件事：检查覆盖和 judgment 项。',
      '契约检查或例子在交付上没通过就判不通过；你要是认为契约漏掉了一条行为，写进 coverageGaps（哪条要求、为什么现在盯不住）；认为两条要求/例子互斥，写进 contractConflicts。两者都由规划师决定怎么改契约。',
      '检查已经跑绿的部分不要在文字里重审实现；如果你认为检查本身不覆盖目标，写 coverageGaps，而不是说“代码不对”。',
      INTERNAL_PROMPT_MARKER,
    ].join('\n'),
    expire: '验收员的退回没有落到 judgment 或覆盖缺口上，这一轮仍未通过。',
  }
}
