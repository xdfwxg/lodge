const FILE = /(?<![*\w])([\w./-]+\.(?:md|markdown|json|jsonc|js|mjs|cjs|ts|tsx|jsx|css|html|txt|yml|yaml|toml|sh|py|go|rs|java))(?![*\w])/g
const LABEL = /(?<![*\w])(完成标准|需要你|待确认|风险|卡点)(?![*\w])/g

// 文件路径用等宽代码，不抢成粗体；只有真正影响决定的词才加粗。
const boldPlain = text => text
  .replace(LABEL, '**$1**')
  .replace(FILE, '`$1`')

// 成员已经自己用 ** 强调时保持原样；没有时只补最影响判断的词，避免整段都粗。
const mergeAdjacentBold = text => {
  let value = text
  for (let pass = 0; pass < 5 && value.includes('****'); pass += 1) {
    const next = value.replace(/\*\*([^*\n]+)\*\*\*\*([^*\n]+)\*\*/g, '**$1$2**')
    if (next === value) break
    value = next
  }
  return value
}

export const emphasizeImportant = text => {
  const value = String(text ?? '')
  if (value === '' || value.includes('**')) return value
  return mergeAdjacentBold(value
    .split(/(```[\s\S]*?```)/g)
    .map(part => {
      if (part.startsWith('```')) return part
      return part
        .split(/(`[^`\n]+`)/g)
        .map(piece => {
          if (piece.startsWith('`') && piece.endsWith('`') && piece.length > 2) return piece
          return boldPlain(piece)
        })
        .join('')
    })
    .join(''))
}
