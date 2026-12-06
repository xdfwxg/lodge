// 执行官交回结果时，第一句是结果，后面的解释是过程；展示和复制都读这一份。
export const firstResultOf = value => {
  const text = String(value ?? '').trim()
  const end = text.search(/[。！？]/)
  if (end >= 0) {
    const lead = text.slice(0, end + 1).trim()
    const rest = text.slice(end + 1).trim()
    // “好的。”这类短开头不是结果；把正文整段留下，不能折成一个空气泡。
    if ([...lead].length >= 12 && [...rest].length >= 16) return { lead, rest }
  }
  const blank = text.search(/\n\s*\n/)
  if (blank < 0) return { lead: text, rest: '' }
  const lead = text.slice(0, blank).trim()
  const rest = text.slice(blank).trim()
  return lead === '' ? { lead: text, rest: '' } : { lead, rest }
}
