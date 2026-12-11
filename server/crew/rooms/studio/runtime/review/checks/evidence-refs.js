// 验收员只判语义残差，判通过时必须引用这一拍真实存在的证据 id。
// 引用只有三类：改动文件、平台检查、预览；文字说明可以写，但不能单独当证据。
// 这不是让判定更好看，而是让“我核对过”能对上一条能查的事实。
import { INTERNAL_PROMPT_MARKER } from '../../../../../internal-prompts.js'

const allowedRefsOf = ({ pending, room }) => {
  const refs = new Set()
  for (const file of Array.isArray(pending?.changedFiles) ? pending.changedFiles : []) {
    if (typeof file === 'string' && file !== '') refs.add(`file:${file}`)
  }
  for (const check of Array.isArray(pending?.acceptance) ? pending.acceptance : []) {
    if (typeof check?.id === 'string' && check.id !== '') refs.add(`check:${check.id}`)
  }
  for (const preview of Array.isArray(room?.previews) ? room.previews : []) {
    if (Number.isInteger(preview?.stage) && preview.stage === pending?.stage && preview?.id !== undefined) {
      refs.add(`preview:${preview.id}`)
    }
  }
  return refs
}

export const evidenceRefsCheck = ({ pending, judgment, room }) => {
  if (typeof judgment?.platformRejected === 'string' && judgment.platformRejected !== '') return null
  const rows = (Array.isArray(judgment?.judgments) ? judgment.judgments : [])
    .filter(row => row?.decision === 'pass')
  if (rows.length === 0) return null
  const allowed = allowedRefsOf({ pending, room })
  // 这一拍没有任何能引用的 id（没有检查、没有改动文件、没有预览）：不能要求引用不存在的东西。
  if (allowed.size === 0) return null
  const bad = rows.filter(row => {
    const refs = Array.isArray(row.evidenceRefs) ? row.evidenceRefs : []
    return refs.length === 0 || !refs.some(ref => allowed.has(ref))
  })
  if (bad.length === 0) return null
  return {
    flag: 'evidenceRefsNudged',
    nudge: [
      '这些逐条判通过的结论没有引用真实证据：',
      ...bad.map(row => `- [${row.clauseId}] ${row.decision}`),
      '把 evidenceRefs 补进 submit_verdict 的 judgments；这一轮能引用的 id 是：',
      ...[...allowed].slice(0, 10).map(ref => `- ${ref}`),
      '文字说明不能单独当证据；判不了就写 uncertain。',
      INTERNAL_PROMPT_MARKER,
    ].join('\n'),
    expire: '判通过的要求没有引用真实证据，这一轮仍未通过。',
  }
}
