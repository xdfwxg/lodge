// 交接卡的人话只保留“为什么、交给你/请复核”这一句。
// 谁被 @、第几步由结构化字段画在卡片头部，不再从这句话里猜。
const escape = value => String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const handoffSentenceOf = (text, targetNames = []) => {
  let value = String(text ?? '')
  for (const name of [...new Set(targetNames)]
    .filter(item => typeof item === 'string' && item !== '')
    .sort((a, b) => b.length - a.length)) {
    value = value.replace(new RegExp(`@${escape(name)}`, 'g'), '')
  }
  // 头部已经有步骤；正文里的“第 N 步「…」”不重复。
  value = value.replace(/第\s*[0-9０-９]+\s*步(?:「[^」\n]*」)?/g, '')
  return value
    .replace(/\s+/g, ' ')
    .replace(/\s+([，。；：、！？])/g, '$1')
    .replace(/([，。；：、！？])\s+/g, '$1')
    .replace(/^[、，,；;：:\s]+/, '')
    .replace(/[、，,；;：:\s]+$/, '')
    .trim()
}
