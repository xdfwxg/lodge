const FILE = /(?<![*\w])([\w./-]+\.(?:md|markdown|json|jsonc|js|mjs|cjs|ts|tsx|jsx|css|html|txt|yml|yaml|toml|sh|py|go|rs|java))(?![*\w])/g

// 像 Claude 一样：正文不自动加粗，只把文件路径显示成等宽代码。
// 加粗只来自成员自己写下的 **，不由平台替它强调。
const plain = text => text.replace(FILE, '`$1`')

export const emphasizeImportant = text => {
  const value = String(text ?? '')
  if (value === '') return value
  return value
    .split(/(```[\s\S]*?```)/g)
    .map(part => {
      if (part.startsWith('```')) return part
      return part
        .split(/(`[^`\n]+`)/g)
        .map(piece => {
          if (piece.startsWith('`') && piece.endsWith('`') && piece.length > 2) return piece
          return plain(piece)
        })
        .join('')
    })
    .join('')
}
