import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { copyIssueOf } from '../../../../shared/product-copy.js'

const nodeRequire = createRequire(import.meta.url)

const load = async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./delivery-card.js', import.meta.url))],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    write: false,
    external: ['react'],
  })
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
    Fragment: 'fragment',
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    createContext: () => ({ Provider: 'provider' }),
    useContext: () => false,
    useMemo: factory => factory(),
    useEffect: () => {},
    useRef: () => ({ current: null }),
  }
  const jsx = (type, props) => ({
    type,
    props: props ?? {},
    children: [].concat(props?.children ?? []).flat(Infinity),
  })
  const jsxRuntime = { Fragment: 'fragment', jsx, jsxs: jsx, jsxDEV: jsx }
  const module = { exports: {} }
  runInNewContext(bundle.outputFiles[0].text, {
    module,
    exports: module.exports,
    require: name => {
      if (name === 'react') return react
      if (name === 'react/jsx-runtime') return jsxRuntime
      if (name.startsWith('node:')) return nodeRequire(name)
      throw new Error(`no platform module ${name}`)
    },
    Intl,
    Date,
  })
  return module.exports
}

const render = node => {
  if (node === null || node === undefined || typeof node !== 'object') return node
  if (typeof node.type === 'function') return render(node.type(node.props))
  return { ...node, children: (node.children ?? []).map(render) }
}
const text = node => {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node !== 'object') return String(node)
  return (node.children ?? []).map(text).join('')
}
const find = (node, match) => {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (match(node)) return node
  for (const child of node.children ?? []) {
    const found = find(child, match)
    if (found !== null) return found
  }
  return null
}

test('the delivery sheet shows goal, stages, verdicts and files', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '设置页保存',
      goal: '保存后刷新仍生效',
      workspacePath: '/tmp/room',
      completedAt: Date.UTC(2026, 10, 12, 4, 0),
      commit: 'abcdef1234567890',
      independenceLabel: '模型自查',
      memberNames: { v1: '复核一', v2: '复核二' },
      workspace: { vcs: 'git' },
      stages: [
        {
          index: 0,
          title: '对齐',
          kind: 'decision',
          state: 'passed',
          results: [],
          verdicts: [],
          changedFiles: [],
        },
        {
          index: 1,
          title: '实现',
          kind: 'deliverable',
          state: 'passed',
          deliverable: '保存后刷新仍生效',
          proof: { entry: 'npm test', status: 'verified' },
          results: [{ id: 'e1', changedFiles: ['src/a.js'] }],
          verdicts: [
            { id: 'v1', authorId: 'v1', pass: true },
            { id: 'v1b', authorId: 'v1', pass: true },
            { id: 'v2', authorId: 'v2', pass: true },
          ],
          changedFiles: ['src/a.js'],
        },
      ],
      changedFiles: ['src/a.js'],
    },
  }))
  assert.match(text(tree), /结果/)
  assert.match(text(tree), /保存后刷新仍生效/)
  // 版本号是内核记账，留在可下载的交付记录里，不进结果卡详情。
  assert.doesNotMatch(text(tree), /abcdef123456/)
  assert.match(text(tree), /复核一/)
  assert.match(text(tree), /复核二/)
  assert.match(text(tree), /src\/a\.js/)
  assert.doesNotMatch(text(tree), /2 步/)
  assert.match(text(tree), /验收员判通过/)
  assert.match(text(tree), /npm test/)
  // 结果卡只说“结果 + 凭什么是这个结果”，不出现验收机器的词。
  assert.match(text(tree), /检查/)
  assert.match(text(tree), /通过/)
  assert.doesNotMatch(text(tree), /证明/)
  assert.equal(copyIssueOf(text(tree)), null)
  assert.match(text(tree), /在文件夹打开/)
})

test('a step the person released says so instead of quoting the verifier’s rejection', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '设置页保存',
      goal: '保存后刷新仍生效',
      stages: [{
        index: 0,
        title: '实现',
        kind: 'deliverable',
        state: 'passed',
        released: true,
        accepted: true,
        results: [{ id: 'e1', changedFiles: [] }],
        verdicts: [{ id: 'v1', authorId: 'v1', pass: false, text: '还差一点' }],
        changedFiles: [],
      }],
      changedFiles: [],
    },
  }))
  assert.match(text(tree), /你放行了这一步/)
  assert.doesNotMatch(text(tree), /验收员判退回/)
})

test('the goal is the user message, not repeated on the result card', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '设置页保存',
      goal: '保存后刷新仍生效',
      stages: [],
      changedFiles: [],
    },
  }))
  assert.doesNotMatch(text(tree), /保存后刷新仍生效/)
})

test('a delivery without a verdict is not shown as verified', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: { name: '零准备', stages: [], changedFiles: [] },
  }))
  assert.match(text(tree), /已交付 · 未验收/)
  assert.doesNotMatch(text(tree), /验收通过/)
})

test('the result card states the limits the work actually ran in', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '设置页保存',
      stages: [{
        index: 0,
        title: '实现',
        state: 'passed',
        results: [{
          id: 'e1',
          changedFiles: [],
          grant: {
            work: 'read-write',
            network: 'none',
            backend: 'mxc',
            capabilities: { gaps: [{ id: 'strict-read-isolation', label: '严格档读隔离' }] },
          },
        }],
        verdicts: [],
        changedFiles: [],
      }],
      changedFiles: [],
    },
  }))
  assert.match(text(tree), /运行限制：只写这个包 · 不出网 · 1 项保护不完整/)
  assert.match(text(tree), /严格档读隔离/)
  assert.equal(copyIssueOf(text(tree)), null)
})

test('the result card says which hosts the round actually reached', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '设置页保存',
      stages: [{
        index: 0,
        title: '实现',
        state: 'passed',
        results: [{
          id: 'e1',
          changedFiles: [],
          grant: { work: 'read-write', network: 'proxy', backend: 'seatbelt', capabilities: { gaps: [] } },
          egress: [
            { host: 'api.deepseek.com', port: 443, verdict: 'allowed', count: 12 },
            { host: 'github.com', port: 443, verdict: 'allowed', count: 2 },
            { host: 'example.com', port: 80, verdict: 'denied', count: 1 },
          ],
        }],
        verdicts: [],
        changedFiles: [],
      }],
      changedFiles: [],
    },
  }))
  // 只报实际连上的主机；被拒绝的不是“连过”。
  assert.match(text(tree), /这轮只连过 api\.deepseek\.com、github\.com/)
  assert.doesNotMatch(text(tree), /这轮只连过[^]*example\.com/)
  assert.equal(copyIssueOf(text(tree)), null)
})

test('a round with no recorded egress says nothing about hosts', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '设置页保存',
      stages: [{
        index: 0,
        title: '实现',
        state: 'passed',
        results: [{ id: 'e1', changedFiles: [], grant: { work: 'read-write', network: 'proxy', capabilities: { gaps: [] } } }],
        verdicts: [],
        changedFiles: [],
      }],
      changedFiles: [],
    },
  }))
  assert.doesNotMatch(text(tree), /这轮只连过/)
})

test('the result card repeats what the boundary actually blocked', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '设置页保存',
      stages: [{
        index: 0,
        title: '实现',
        state: 'passed',
        results: [{ id: 'e1', changedFiles: [] }],
        verdicts: [],
        changedFiles: [],
      }],
      denials: [
        { id: 'd1', text: '被运行限制挡住：试过读 /Users/x/.ssh/id_ed25519', operation: 'file-read-data', target: '/Users/x/.ssh/id_ed25519' },
        { id: 'd2', text: '被运行限制挡住：试过写 /Users/x/another/notes.md', operation: 'file-write-data', target: '/Users/x/another/notes.md' },
      ],
      changedFiles: [],
    },
  }))
  assert.match(text(tree), /中途被运行限制挡住 2 次/)
  assert.match(text(tree), /试过读 \/Users\/x\/\.ssh\/id_ed25519/)
  assert.match(text(tree), /试过写 \/Users\/x\/another\/notes\.md/)
  assert.equal(copyIssueOf(text(tree)), null)
})

test('the details offer the repro bundle only when the caller can download it', async () => {
  const { DeliveryCard } = await load()
  const base = {
    name: '设置页保存',
    stages: [],
    changedFiles: [],
  }
  const without = render(DeliveryCard({ delivery: base }))
  assert.doesNotMatch(text(without), /下载复现包/)
  const withRepro = render(DeliveryCard({ delivery: base, onDownloadRepro: () => {} }))
  assert.match(text(withRepro), /下载复现包/)
  assert.equal(copyIssueOf(text(withRepro)), null)
})

test('the details are a visible fold on the card, not a hover-only icon', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: { name: '设置页保存', stages: [], changedFiles: [] },
    onDownloadRepro: () => {},
  }))
  const summary = find(tree, node => node.type === 'summary' && text(node) === '详情')
  assert.ok(summary, '详情折叠要有可见的 summary')
  assert.notEqual(summary.props?.className, 'visually-hidden')
  // 复现包就在这个折叠里，卡片一打开就能找到，不需要先 hover。
  const fold = find(tree, node => node.props?.className?.includes?.('studio-delivery-details'))
  assert.ok(fold)
  assert.match(text(fold), /下载复现包/)
})

test('a delivered result offers a rewind entry only when the caller can rewind', async () => {
  const { DeliveryCard } = await load()
  const delivery = {
    name: '零准备',
    stages: [{ index: 0, title: '写文件', deliverable: 'hello.txt', results: [], verdicts: [], changedFiles: ['hello.txt'] }],
    changedFiles: ['hello.txt'],
  }
  assert.match(text(render(DeliveryCard({ delivery, onRewind: () => {} }))), /退回重做/)
  assert.doesNotMatch(text(render(DeliveryCard({ delivery }))), /退回重做/)
})

test('a delivered result offers 接着做 only when the caller can continue', async () => {
  const { DeliveryCard } = await load()
  const delivery = {
    name: '零准备',
    stages: [{ index: 0, title: '写文件', deliverable: 'hello.txt', results: [], verdicts: [], changedFiles: ['hello.txt'] }],
    changedFiles: ['hello.txt'],
  }
  let continued = 0
  const tree = render(DeliveryCard({ delivery, onContinue: () => { continued += 1 } }))
  const button = find(tree, node => node.type === 'button' && text(node) === '接着做')
  assert.ok(button)
  button.props.onClick()
  assert.equal(continued, 1)
  assert.doesNotMatch(text(render(DeliveryCard({ delivery }))), /接着做/)
})

test('a verified result shows the verdict, not a waiting notice', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '零准备',
      goal: '写一个 hello.txt',
      stages: [{
        index: 1,
        title: '写文件',
        kind: 'deliverable',
        deliverable: 'hello.txt',
        results: [{ id: 'e1', changedFiles: ['hello.txt'] }],
        verdicts: [{ id: 'v1', authorId: 'v1', pass: true, text: 'hello.txt 内容正确' }],
        changedFiles: ['hello.txt'],
      }],
      changedFiles: ['hello.txt'],
    },
  }))
  assert.match(text(tree), /验收：hello\.txt 内容正确/)
  assert.doesNotMatch(text(tree), /等验收员复核/)
})

test('cost reads as a number, a lower bound, or unknown', async () => {
  const { DeliveryCard } = await load()
  const base = { name: '设置页保存', stages: [], commands: [], changedFiles: [] }
  const reported = render(DeliveryCard({
    delivery: { ...base, usage: { costMicroUsd: 4200, costStatus: 'reported' } },
  }))
  assert.match(text(reported), /\$0\.0042/)
  const partial = render(DeliveryCard({
    delivery: { ...base, usage: { costMicroUsd: 4000, costStatus: 'partial' } },
  }))
  assert.match(text(partial), /至少 \$0\.0040/)
  const unknown = render(DeliveryCard({
    delivery: { ...base, usage: { costMicroUsd: 0, costStatus: 'unknown' } },
  }))
  // 标签已经写“费用”，值只说未知，不重复。
  // 标签已经写“费用”，值只说未知，不重复。
  const costRowOf = node => {
    if (node === null || typeof node !== 'object') return null
    if (node.props?.className === 'crew-kv' && text(node).startsWith('费用')) return node
    for (const child of node.children ?? []) {
      const hit = costRowOf(child)
      if (hit !== null) return hit
    }
    return null
  }
  assert.equal(text(costRowOf(unknown).children[1]), '未知')
  assert.doesNotMatch(text(unknown), /\$0\.0000/)
})

test('an artifact and its relative changed path are counted once', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '设置页保存',
      workspacePath: '/tmp/room',
      stages: [],
      artifacts: [{ path: '/tmp/room/src/a.js', relativePath: 'src/a.js' }],
      changedFiles: ['src/a.js'],
    },
  }))
  assert.match(text(tree), /1 个文件/)
  assert.doesNotMatch(text(tree), /其他改动/)
  assert.doesNotMatch(text(tree), /改动文件/)
})

test('a sample artifact opens its content in the card instead of the filesystem', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '发布前检查清单',
      sample: true,
      stages: [],
      artifacts: [{ path: 'RELEASE_CHECKLIST.md', content: '- [ ] 检查' }],
    },
  }))
  assert.match(text(tree), /查看/)
  assert.match(text(tree), /- \[ \] 检查/)
  assert.doesNotMatch(text(tree), /打开/)
})

test('a Markdown result is typeset, a plain result keeps its lines', async () => {
  const { DeliveryPreview } = await load()
  const document = render(DeliveryPreview({ kind: 'document', content: '# 报告', image: null, alt: 'report.md' }))
  assert.notEqual(find(document, node => String(node.props?.className ?? '').includes('md_markdown')), null)
  assert.equal(find(document, node => node.type === 'pre'), null)
  const preview = find(document, node => node.props?.className === 'studio-delivery-preview')
  assert.equal(preview.props.tabIndex, 0)
  assert.equal(preview.props.role, 'region')
  assert.match(preview.props['aria-label'], /交付结果预览/)
  const plain = render(DeliveryPreview({ kind: 'text', content: 'line one\nline two', image: null, alt: 'notes.txt' }))
  assert.equal(text(find(plain, node => node.type === 'pre')), 'line one\nline two')
})

test('an image result shows the image itself', async () => {
  const { DeliveryPreview } = await load()
  const tree = render(DeliveryPreview({
    kind: 'image',
    content: '',
    image: 'data:image/png;base64,AAAA',
    alt: 'shot.png',
  }))
  const image = find(tree, node => node.type === 'img')
  assert.equal(image.props.src, 'data:image/png;base64,AAAA')
  assert.equal(image.props.alt, 'shot.png')
})

test('a readable result wins over a file that cannot be previewed', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '检查报告',
      stages: [],
      artifacts: [
        { path: 'guide.pdf', kind: 'file' },
        { path: 'report.md', kind: 'document', content: '# 结果正文' },
      ],
      changedFiles: [],
    },
  }))
  const preview = find(tree, node => node.props?.className === 'studio-delivery-preview')
  assert.notEqual(find(preview, node => String(node.props?.className ?? '').includes('md_markdown')), null)
  assert.equal(find(tree, node => node.props?.className === 'studio-delivery-file'), null)
})

test('the delivery card says what is left for a person to judge', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '设置页保存',
      goal: '保存后刷新仍生效',
      stages: [],
      changedFiles: [],
      acceptance: {
        machine: 2,
        judgment: 1,
        residual: [{ id: 'c2', statement: '文案读起来像人话', why: '没有可执行的判断' }],
      },
    },
  }))
  assert.match(text(tree), /1 条只能人判断/)
  assert.match(text(tree), /2 条可重跑检查/)
  assert.match(text(tree), /文案读起来像人话/)
  assert.match(text(tree), /没有可执行的判断/)
})

test('the delivery card says whether every goal sentence has a home', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '设置页保存',
      goal: '保存后刷新仍生效。README 里补两行用法。',
      stages: [],
      changedFiles: [],
      goalCoverage: {
        hasCovers: true,
        total: 2,
        covered: 1,
        excluded: 0,
        uncovered: [{ index: 1, text: 'README 里补两行用法' }],
      },
    },
  }))
  assert.match(text(tree), /目标 2 句里 1 句有契约要求/)
  assert.match(text(tree), /README 里补两行用法/)
})

test('the delivery sheet shows the contract trace when present', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '设置页保存',
      goal: '保存后刷新仍生效',
      workspacePath: '/tmp/room',
      completedAt: 1,
      memberNames: {},
      workspace: { vcs: 'git' },
      stages: [],
      trace: {
        contractRevision: 2,
        changes: [{ op: 'change', clauseId: 'c1', fields: ['acceptance'] }],
        impact: { stages: [1], invalidatedChecks: ['c1'] },
        clauses: [
          { id: 'c1', statement: '保存后刷新仍生效', passed: true },
          { id: 'c2', statement: '.env 不进改动', passed: false },
        ],
        stages: [],
      },
    },
  }))
  const body = text(tree)
  assert.match(body, /合同要求/)
  assert.match(body, /v2/)
  assert.match(body, /保存后刷新仍生效/)
  assert.match(body, /已验/)
  assert.match(body, /未验/)
  // 改版带影响面：改了几处、影响哪一步、几条旧检查作废。
  assert.match(body, /本版改了 1 处/)
  assert.match(body, /影响第 2 步/)
  assert.match(body, /1 条旧检查作废/)
})

test('a contract clause expands to the evidence behind it', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '导出',
      goal: '导出按钮可用',
      workspacePath: '/tmp/room',
      completedAt: 1,
      memberNames: { verifier: '验收员' },
      workspace: { vcs: 'git' },
      stages: [{
        index: 0,
        title: '实现',
        deliverable: '导出',
        results: [{ evidenceId: 'e1', resultText: '加了导出按钮', proof: null }],
        verdicts: [{
          id: 'v1',
          authorId: 'verifier',
          pass: true,
          text: '按钮可见',
          checks: [{ id: 'c1', statement: '导出按钮可用', command: 'npm test', status: 'passed' }],
        }],
      }],
      trace: {
        contractRevision: 1,
        clauses: [{ id: 'c1', statement: '导出按钮可用', observable: '点导出有文件', passed: true, stages: [0] }],
        stages: [{ index: 0, title: '实现', passed: true, evidenceId: 'e1', verdictId: 'v1' }],
      },
    },
  }))
  const body = text(tree)
  assert.match(body, /看到：点导出有文件/)
  assert.match(body, /加了导出按钮/)
  assert.match(body, /验收员/)
  assert.match(body, /按钮可见/)
  assert.match(body, /检查 1 条通过/)
})

test('the sheet says when this room has no verifier that can see images', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '设置页保存',
      stages: [],
      changedFiles: [],
      vision: { needed: true, declared: false, checked: false, seen: null, numbers: null, missing: false },
    },
  }))
  assert.match(text(tree), /这间房的验收员看不到图，效果图没有核对/)
  assert.equal(copyIssueOf(text(tree)), null)
})

test('the sheet says when vision is still unknown, not that the verifier cannot see', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '设置页保存',
      stages: [],
      changedFiles: [],
      vision: { needed: true, declared: null, checked: false, seen: null, numbers: null, missing: false },
    },
  }))
  assert.match(text(tree), /验收员能不能看图还没确认/)
  assert.equal(copyIssueOf(text(tree)), null)
})

test('a human-judged visual result asks the person to look, not calls it unchecked', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '鸟图',
      stages: [],
      changedFiles: [],
      vision: { needed: true, judgedBy: 'human', declared: false, checked: false, seen: null, numbers: null, missing: true },
    },
  }))
  assert.match(text(tree), /这一步的效果图由你看/)
  assert.doesNotMatch(text(tree), /这次验收只看了文字/)
  assert.equal(copyIssueOf(text(tree)), null)
})

test('a mixed visual result says part machine, part person', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '鸟图',
      stages: [],
      changedFiles: [],
      vision: { needed: true, judgedBy: 'mixed', declared: true, checked: false, seen: null, numbers: null, missing: true },
    },
  }))
  assert.match(text(tree), /机器核对了一部分效果，另一部分由你看/)
  assert.equal(copyIssueOf(text(tree)), null)
})

test('the sheet says previews may miss external assets', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '设置页保存',
      stages: [],
      changedFiles: [],
      vision: { needed: true, declared: true, checked: true, seen: true, numbers: null, missing: false, unloaded: 2 },
    },
  }))
  assert.match(text(tree), /效果图有 2 个外部资源没有加载/)
  assert.equal(copyIssueOf(text(tree)), null)
})

test('the sheet says how this delivery compares with the last one', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '设置页保存',
      stages: [],
      changedFiles: ['a.js'],
      summary: { durationMs: 240_000 },
      previous: {
        completedAt: Date.UTC(2026, 10, 10, 4, 0),
        status: 'completed',
        files: 3,
        reworks: 1,
        turns: 4,
        costMicroUsd: 12_000,
        costStatus: 'reported',
        durationMs: 150_000,
        passed: true,
      },
    },
  }))
  assert.match(text(tree), /用时4 分钟/)
  assert.match(text(tree), /上次/)
  assert.match(text(tree), /3 个文件 · 重做 1 次 · 用时 3 分钟/)
  assert.equal(copyIssueOf(text(tree)), null)
})

test('each delivered step shows how long it took', async () => {
  const { DeliveryCard } = await load()
  const tree = render(DeliveryCard({
    delivery: {
      name: '设置页保存',
      changedFiles: [],
      stages: [{
        index: 0,
        title: '实现',
        kind: 'deliverable',
        state: 'passed',
        activatedAt: 1_000,
        passedAt: 121_000,
        results: [],
        verdicts: [],
        changedFiles: [],
      }],
    },
  }))
  assert.match(text(tree), /用时 2 分钟/)
  assert.equal(copyIssueOf(text(tree)), null)
})
