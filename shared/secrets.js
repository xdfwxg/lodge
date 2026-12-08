// 秘密脱敏：日志、提示词、证据和记忆都从这里过一遍。
// 宁可多遮一层，也不把 token、password 或 .env 的值带进上下文。
// 凭证形状只留一份：shared/redaction-patterns.json，基座的回执脱敏也读它。
import patterns from './redaction-patterns.json' with { type: 'json' }

const KEY_WORD = `[A-Za-z0-9_-]*(?:${patterns.key_names.join('|')})[A-Za-z0-9_-]*`
const SECRET_KEY = new RegExp(KEY_WORD, 'i')
const KEY_VALUE = new RegExp(`(${KEY_WORD}\\s*[:=]\\s*)(["']?)([^\\s"',;]{6,})\\2`, 'gi')
const TOKEN_PATTERNS = patterns.token_patterns.map(({ pattern, flags }) => new RegExp(pattern, flags))

const redactEnvLine = line => {
  const match = line.match(/^(\s*(?:export\s+)?)([A-Z0-9_]+)(\s*=\s*)(.*)$/)
  if (match === null || !SECRET_KEY.test(match[2])) return line
  return `${match[1]}${match[2]}${match[3]}[redacted]`
}

export const redactSecrets = value => {
  let text = String(value ?? '')
  for (const pattern of TOKEN_PATTERNS) text = text.replace(pattern, '[redacted]')
  text = text.replace(KEY_VALUE, (_, prefix, quote) => `${prefix}${quote}[redacted]${quote}`)
  return text.split('\n').map(redactEnvLine).join('\n')
}
