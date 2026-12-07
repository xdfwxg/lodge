// 目标覆盖：目标按句读，每句要么被某条要求的 covers 原样接住，要么在非目标里写明不做。
// 平台只做逐字匹配，不判断“接住得对不对”；作用是把漏句从隐形变成可见。
import { coverageKeyOf } from './contract.js'

const SENTENCE_SPLIT = /[。；;！？!?\n]+/u

const keysOf = values => (Array.isArray(values) ? values : [])
  .map(value => coverageKeyOf(value))
  .filter(key => key.length >= 2)

export const goalCoverageOf = ({ goal = '', outcomes = [], nonGoals = [] } = {}) => {
  const sentences = String(goal)
    .split(SENTENCE_SPLIT)
    .map(sentence => sentence.trim())
    .filter(sentence => coverageKeyOf(sentence).length >= 2)
  const covers = keysOf((Array.isArray(outcomes) ? outcomes : [])
    .flatMap(outcome => (Array.isArray(outcome?.covers) ? outcome.covers : [])))
  const excluded = keysOf(nonGoals)
  const covered = []
  const writtenOff = []
  const uncovered = []
  for (const [index, sentence] of sentences.entries()) {
    const key = coverageKeyOf(sentence)
    if (covers.some(cover => cover.includes(key) || key.includes(cover))) {
      covered.push(index)
    } else if (excluded.some(item => item.includes(key) || key.includes(item))) {
      writtenOff.push(index)
    } else {
      uncovered.push({ index, text: sentence.slice(0, 200) })
    }
  }
  return {
    // 老契约没有 covers：不把“全都未覆盖”当成漏句，调用方据此决定显不显示。
    hasCovers: covers.length > 0,
    total: sentences.length,
    covered: covered.length,
    excluded: writtenOff.length,
    uncovered,
  }
}

export const goalCoverageTextOf = coverage => {
  if (coverage === null || coverage === undefined || coverage.hasCovers !== true || coverage.total === 0) return ''
  const base = `目标 ${coverage.total} 句里 ${coverage.covered} 句有契约要求，${coverage.excluded} 句写明不做`
  if (coverage.uncovered.length === 0) return `${base}。`
  return `${base}；还有 ${coverage.uncovered.length} 句没有着落：${coverage.uncovered.slice(0, 3).map(item => item.text).join('；')}${coverage.uncovered.length > 3 ? '…' : ''}。`
}
