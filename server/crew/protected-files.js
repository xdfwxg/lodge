// 受保护文件：依赖清单、锁文件、CI/构建配置和环境文件。
// 它们能改变整条流水线，单靠验收员“看一眼”不够；要 PASS 必须逐条确认。
// “哪些文件算测试”在 shared/test-paths.js 定义一次；计划期也读同一份。
import { createHash } from 'node:crypto'
import { isTestPath, normalizePath } from '../../shared/test-paths.js'

export { isTestPath }

const PROTECTED = [
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock)$/i,
  /(^|\/)(package\.json|pyproject\.toml|requirements\.txt|Cargo\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|Gemfile)$/i,
  /(^|\/)\.env(?:\.[^/]*)?$/i,
  /(^|\/)\.npmrc$/i,
  /(^|\/)\.github\//i,
  /(^|\/)\.gitlab-ci\.ya?ml$/i,
  /(^|\/)(Dockerfile|docker-compose\.[^/]+)$/i,
  /(^|\/)[^/]*\.config\.(?:js|mjs|cjs|ts|mts|cts)$/i,
  /(^|\/)tsconfig[^/]*\.json$/i,
  /(^|\/)\.eslintrc(?:\.[^/]*)?$/i,
  /(^|\/)scripts\/[^/]+$/i,
]

// 既有测试也是判分标准：改断言、删检查等同于改判卷的尺子。
// 新增测试不在内——补测试是正常 TDD，削弱既有检查才是要人确认的动作。
// 从 diff 里取“既有测试”的改动；没有 diff（工作区不是 git）时保守地把测试文件都算上。
const HEADER = 'diff --git '

// git 会把空格以外的特殊路径写成 C 风格转义（中文、引号），先还原再判断。
const unquoteGitPath = token => {
  if (!token.startsWith('"')) return token
  const body = token.slice(1, token.endsWith('"') ? -1 : undefined)
  const bytes = []
  for (let at = 0; at < body.length; at += 1) {
    const ch = body[at]
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'))
      continue
    }
    const next = body[at + 1]
    if (next !== undefined && /[0-7]/.test(next)) {
      bytes.push(parseInt(body.slice(at + 1, at + 4), 8))
      at += 3
      continue
    }
    const escape = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', a: '\x07', '"': '"', '\\': '\\' }[next] ?? next ?? ''
    bytes.push(...Buffer.from(escape, 'utf8'))
    at += 1
  }
  return Buffer.from(bytes).toString('utf8')
}

const headerPaths = line => {
  const rest = line.slice(HEADER.length)
  if (!rest.startsWith('"')) {
    const match = rest.match(/^a\/(.+?) b\/(.+)$/)
    return match === null ? null : [match[1], match[2]]
  }
  let end = 1
  while (end < rest.length) {
    if (rest[end] === '\\') { end += 2; continue }
    if (rest[end] === '"') break
    end += 1
  }
  const before = unquoteGitPath(rest.slice(0, end + 1)).replace(/^a\//, '')
  const after = unquoteGitPath(rest.slice(end + 2)).replace(/^b\//, '')
  return [before, after]
}

// 从整段 diff 里只取这几个文件的段：指纹和决定回合看的是同一份改动。
const diffSectionsOf = (text, wanted) => {
  const sections = []
  let current = null
  let lines = []
  const flush = () => {
    if (current !== null && wanted.has(current)) sections.push({ path: current, text: lines.join('\n') })
  }
  for (const line of text.split('\n')) {
    if (line.startsWith(HEADER)) {
      flush()
      const paths = headerPaths(line)
      current = paths === null ? null : normalizePath(paths[1])
      lines = [line]
      continue
    }
    if (current !== null) lines.push(line)
  }
  flush()
  return sections
}

// 这一版改动到底把判分标准改成了什么：路径和对应的 diff 段一起进指纹。
// 规划师确认过一次之后，只有同样的改法才放行；执行官再改一版，指纹变了，要重新确认。
export const testChangeFingerprintOf = ({ files = [], diff = '' } = {}) => {
  const edited = [...new Set((Array.isArray(files) ? files : []).map(normalizePath).filter(isTestPath))]
  if (edited.length === 0) return ''
  const text = typeof diff === 'string' ? diff : ''
  const sections = diffSectionsOf(text, new Set(edited))
  const body = sections.length > 0
    ? sections.map(section => `${section.path}\n${section.text}`).sort().join('\n')
    : edited.sort().join('\n')
  return createHash('sha256').update(body).digest('hex').slice(0, 16)
}

// 规划师做决定时要看的是“测试改成了什么”，不是只改过哪些文件。
// 只截这几段，并且限长：决定回合的提示词不能被一份大 diff 撑爆。
export const testChangeDiffOf = ({ files = [], diff = '', limit = 8000 } = {}) => {
  const edited = [...new Set((Array.isArray(files) ? files : []).map(normalizePath).filter(isTestPath))]
  if (edited.length === 0) return ''
  const text = typeof diff === 'string' ? diff : ''
  const body = diffSectionsOf(text, new Set(edited)).map(section => section.text).join('\n')
  if (body === '') return ''
  const max = Number.isInteger(limit) && limit > 0 ? limit : 8000
  return body.length <= max ? body : `${body.slice(0, max)}\n…（diff 太长，后面截断了）`
}

export const existingTestChangesOf = ({ files = [], diff = '' } = {}) => {
  const text = typeof diff === 'string' ? diff : ''
  if (text === '') {
    return [...new Set((Array.isArray(files) ? files : []).map(normalizePath).filter(isTestPath))]
  }
  const changed = new Set()
  let current = null
  let added = false
  let removed = false
  // 只有删/改了既有断言才算动判分标准；只在文件末尾追加用例是正常补测试。
  const flush = () => {
    if (current !== null && !added && removed && isTestPath(current)) changed.add(current)
  }
  for (const line of text.split('\n')) {
    if (line.startsWith(HEADER)) {
      flush()
      const paths = headerPaths(line)
      current = paths === null ? null : normalizePath(paths[1])
      added = false
      removed = false
      continue
    }
    if (current === null) continue
    if (line.startsWith('new file mode ')) added = true
    // `--- a/file` 是文件头，不是删除行。
    if (line.startsWith('deleted file mode ')) removed = true
    if (line.startsWith('-') && !line.startsWith('--- ')) removed = true
  }
  flush()
  return [...changed]
}

export const isProtectedPath = value => {
  const path = normalizePath(value)
  return path !== '' && PROTECTED.some(pattern => pattern.test(path))
}

export const protectedFilesOf = files => (
  [...new Set((Array.isArray(files) ? files : [])
    .map(normalizePath)
    .filter(isProtectedPath))]
)
