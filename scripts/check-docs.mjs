import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = file => readFileSync(resolve(root, file), 'utf8')

let failures = 0
const must = (label, condition) => {
  if (condition) return
  console.error(`FAIL ${label}`)
  failures += 1
}

const docs = {
  'README.md': read('README.md'),
  'Lodge.md': read('Lodge.md'),
  'docs/bots.md': read('docs/bots.md'),
}

const judgmentDocs = {
  'CLAUDE.md': read('CLAUDE.md'),
}

// 结构：根目录只放入口、产品与判断、agent 契约；docs 只放细则。
const rootDocs = readdirSync(root).filter(name => name.endsWith('.md')).sort()
must(
  'root keeps README, Lodge and CLAUDE',
  JSON.stringify(rootDocs) === JSON.stringify(['CLAUDE.md', 'Lodge.md', 'README.md']),
)
const docsDir = readdirSync(resolve(root, 'docs')).filter(name => name.endsWith('.md')).sort()
must('docs keeps only bots.md', JSON.stringify(docsDir) === JSON.stringify(['bots.md']))

for (const [file, text] of Object.entries(docs)) {
  if (file === 'README.md') continue
  must(`${file} says what it answers`, text.includes('本文回答'))
}

// README 是唯一入口：产品规则、判断内核和细则都能从入口点开。
must('README links Lodge.md', docs['README.md'].includes('(Lodge.md)'))
must('README links docs/bots.md', docs['README.md'].includes('(docs/bots.md)'))

// 文档里点名的测试文件必须真的存在：写了一个早就删掉/改名的测试，等于没有证据。
// 文档常用裸文件名（`copy.test.js`），所以按全仓库测试文件的 basename 一起认。
const testFiles = []
const collectTests = dir => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'target') continue
    const path = resolve(dir, entry.name)
    if (entry.isDirectory()) { collectTests(path); continue }
    if (/\.(?:test|spec)\.(?:js|mjs)$/.test(entry.name)) testFiles.push(relative(root, path).replaceAll('\\', '/'))
  }
}
for (const dir of ['server', 'shared', 'ui/src', 'scripts', 'evals', 'electron', 'base-rs', 'e2e']) {
  collectTests(resolve(root, dir))
}
for (const [file, text] of Object.entries({ ...docs, ...judgmentDocs })) {
  for (const match of text.matchAll(/`([^`]+\.(?:test|spec)\.(?:js|mjs))`/g)) {
    const target = match[1].trim()
    if (target.includes(' ')) continue
    // 引用可以写全路径，也可以写相对 server/crew 之类的尾部路径；尾部必须恰好对上一份测试。
    // 对不上或对上多份（引用有歧义、或者旧文件删了另有同名）都算没有证据。
    const matches = testFiles.filter(file => file === target || file.endsWith(`/${target}`))
    const known = existsSync(resolve(root, target)) || matches.length === 1
    must(`${file} cites an existing test ${target}`, known)
  }
}

// 文档互链必须落到真实文件。
for (const [file, text] of Object.entries({ ...docs, ...judgmentDocs })) {
  const dir = dirname(resolve(root, file))
  for (const match of text.matchAll(/\]\((?!https?:|#)([^)\s]+)\)/g)) {
    const target = match[1].split('#')[0]
    if (target === '') continue
    must(`${file} link ${target} resolves`, existsSync(resolve(dir, target)))
  }
}

// 每份文档保留自己的骨架；改版可以换句子，不能悄悄换职责。
must('Lodge.md keeps the principle ledger', docs['Lodge.md'].includes('## 原则总表'))
must('Lodge.md keeps the anti-patterns', docs['Lodge.md'].includes('### 反模式'))
must('Lodge.md keeps the judgment kernel', docs['Lodge.md'].includes('## 判断内核'))
must('Lodge.md keeps the honesty boundary', docs['Lodge.md'].includes('## 诚实边界'))
must('Lodge.md keeps the negative boundary', docs['Lodge.md'].includes('约束副作用，不约束思考'))
must('Lodge.md keeps the agent negative list', docs['Lodge.md'].includes('**不做的（负面清单）：**'))
must('Lodge.md keeps the agent base', docs['Lodge.md'].includes('## Agent 系统底座'))
must('Lodge.md keeps tool as permission', docs['Lodge.md'].includes('### 工具面就是权限面'))
must('Lodge.md keeps external content untrusted', docs['Lodge.md'].includes('### 外部内容不可信'))
must('Lodge.md keeps context as budget', docs['Lodge.md'].includes('### 上下文是预算'))
must('Lodge.md keeps unknown is not allow', docs['Lodge.md'].includes('**未知不等于允许。**'))
must('Lodge.md keeps supervision as control plane', docs['Lodge.md'].includes('监督只决定是否继续或停止'))
must('Lodge.md keeps the product north star', docs['Lodge.md'].includes('## 产品北极星'))
must('Lodge.md keeps the improvement order', docs['Lodge.md'].includes('怎么让它更聪明'))
must('bots keeps the product character', docs['docs/bots.md'].includes('## 产品特色'))
must('bots keeps the implementation structure', docs['docs/bots.md'].includes('## 实现结构'))
must('bots keeps the runtime and recovery map', docs['docs/bots.md'].includes('## 运行与恢复'))
must('bots keeps the interface language', docs['docs/bots.md'].includes('## 界面与文案'))
must('bots keeps acceptance and real runs', docs['docs/bots.md'].includes('## 验收与真实运行'))
must('bots keeps the type scale', docs['docs/bots.md'].includes('| 页面 / 对话框标题 | 20 / 26 | 600 |'))
must('bots defers product rules to Lodge', docs['docs/bots.md'].includes('**文档边界**') && docs['docs/bots.md'].includes('产品判断以 `Lodge.md` 为准'))
must('bots points product character at Lodge', docs['docs/bots.md'].includes('完整定义在 [Lodge.md'))
must('bots points UI principles at Lodge', docs['docs/bots.md'].includes('原则见 [Lodge.md 的「界面与语言」]'))
must('bots does not claim to be the product source', !/本文[^。\n]{0,30}唯一判断源/.test(docs['docs/bots.md']))
must('Lodge points at bots for implementation', docs['Lodge.md'].includes('见 `docs/bots.md`'))
must('Lodge states the product/implementation split', docs['Lodge.md'].includes('产品规则以本文为准'))
must('Lodge keeps implementation mechanics out', !/server\/crew\/|relay\.js|SKILL\.md/.test(docs['Lodge.md']))
must('Lodge drops retired terms', !/(探针池|模型自查)/.test(docs['Lodge.md']))

// 产品判断是独立人格，不靠回答格式：保留判断权和反对权，不锁模板。
const textOf = { ...docs, ...judgmentDocs }
for (const [file, label, snippet] of [
  ['CLAUDE.md', 'an independent judge, not a closing label', '由一套独立的乔布斯式人格来判断，不是回答末尾的装饰'],
  ['CLAUDE.md', 'the right to disagree', '它可以反对你'],
  ['CLAUDE.md', 'no persona label at the end', '不写「乔布斯视角」这类空标签'],
  ['Lodge.md', 'four questions and two rules', '## 判断内核'],
  ['Lodge.md', 'the right to refuse the user', '有权反对用户'],
  ['Lodge.md', 'not a yes-man', '不当应声虫'],
  ['Lodge.md', 'taste is tradeoffs, not style', '乔布斯的标准是取舍，不是风格'],
]) must(`${file} keeps ${label}`, textOf[file].includes(snippet))

// 原则只有一处索引：领域文档指向总表，不各自另立一套。
must('docs/bots.md points at the principle ledger', docs['docs/bots.md'].includes('Lodge.md#原则总表'))

for (const file of [
  '架构升级.md',
  '设计语言.md',
  '理念升级.md',
  '设计思想.md',
  '架构.md',
  '重构.md',
  '新方案.md',
  '漫漫人生路.md',
  'token上下文.md',
  'docs/lodge-design.md',
  'docs/architecture.md',
  'docs/design.md',
  'docs/operations.md',
  'docs/testing/acceptance-matrix.md',
  'docs/architecture-layers.md',
  'docs/reuse-map.md',
  'docs/python-fastapi-feasibility.md',
  'docs/macos-desktop.md',
  'docs/runtimes.md',
  'docs/project-room.md',
]) {
  must(`${file} stays merged or deleted`, !existsSync(resolve(root, file)))
}

const stale = /(?:理念升级|设计语言\.md|架构升级\.md|设计思想\.md|docs\/lodge-design|lodge-design\.md|reuse-map|docs\/architecture\.md|docs\/design\.md|docs\/operations\.md|acceptance-matrix\.md)/
for (const [file, text] of Object.entries(docs)) {
  must(`${file} does not point at retired docs`, !stale.test(text))
}

// 这些文档不进公开仓库：运行现场、内部草稿和个人策略只留本地。
// 只看 tracked + untracked-not-ignored；.data/ 这类已忽略的本地副本不误伤。
const FORBIDDEN_DOCS = [
  [/^docs\/.*dogfood.*\.md$/i, 'dogfood 记录只留本地'],
  [/^docs\/.*-log\.md$/i, '运行日志只留本地'],
  [/(^|\/)[^/]*-PLAN\.md$/i, '内部计划只留本地'],
  [/(^|\/)PLAN\.md$/i, '内部计划只留本地'],
  [/(^|\/)(NOTES|TODO|SCRATCH)\.md$/i, '内部草稿只留本地'],
  [/(^|\/)draft.*\.md$/i, '草稿只留本地'],
  [/\.local\.md$/i, '本地笔记只留本地'],
  [/^(notes|private|drafts|strategy)\//, '个人笔记只留本地'],
  [/(^|\/)(transcripts|traces|diagnostics|exports)\//, '会话与诊断产物只留本地'],
  [/(^|\/)(roadmap|pricing|customers)\.md$/i, '商业策略只留本地'],
]

let repoFiles = []
let trackedFiles = new Set()
try {
  repoFiles = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean)
  trackedFiles = new Set(execFileSync('git', ['ls-files', '-z', '--cached'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean))
} catch (error) {
  console.error(`FAIL git file list unavailable: ${error.message}`)
  failures += 1
}

for (const file of repoFiles) {
  const hit = FORBIDDEN_DOCS.find(([pattern]) => pattern.test(file))
  if (hit === undefined) continue
  if (!existsSync(resolve(root, file))) {
    // 工作树删了但索引里还在：提交时会把禁入文件带回来。
    if (trackedFiles.has(file)) {
      console.error(`FAIL ${file} is still tracked; stage its deletion (${hit[1]})`)
      failures += 1
    }
    continue
  }
  console.error(`FAIL ${file} stays out of the repo (${hit[1]})`)
  failures += 1
}

if (failures > 0) process.exit(1)
console.log(`docs: ok (${Object.keys(docs).length} files + judgment)`)
