// 工作室的“步骤”只指数得出来的交付步骤：目标对齐和验收与结论是阶段，不是步骤。
// 规划师可能把“第 1 步：”写进标题；编号由系统统一加一次，标题只留交付物名。
const STEP_PREFIX = /^\s*第\s*[0-9０-９]+\s*步\s*(?:[：:、，,·・\-—–]\s*)?/

export const stepTitleOf = (title, max = 0) => {
  const text = String(title ?? '')
    .replace(STEP_PREFIX, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (max <= 0) return text
  const chars = [...text]
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text
}

export const stepNumberAt = (stages, index) => {
  if (!Number.isInteger(index) || index < 0) return null
  const list = Array.isArray(stages) ? stages : []
  if (list[index] === undefined || list[index].kind !== 'deliverable') return null
  let number = 0
  for (let at = 0; at <= index; at += 1) {
    if (list[at]?.kind === 'deliverable') number += 1
  }
  return number === 0 ? null : number
}

export const stepLabelAt = (stages, index) => {
  const number = stepNumberAt(stages, index)
  return number === null ? '' : `第 ${number} 步`
}

export const stepHeadingAt = (stages, index, { title, maxTitle = 0 } = {}) => {
  const list = Array.isArray(stages) ? stages : []
  const name = stepTitleOf(title === undefined ? list[index]?.title : title, maxTitle)
  const number = stepNumberAt(list, index)
  if (number === null) return name
  return name === '' ? `第 ${number} 步` : `第 ${number} 步「${name}」`
}
