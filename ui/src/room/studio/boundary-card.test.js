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
    entryPoints: [fileURLToPath(new URL('./boundary-card.js', import.meta.url))],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    write: false,
    external: ['react'],
  })
  const react = {
    createContext: () => ({ Provider: 'provider' }),
    useContext: () => false,
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
    Fragment: 'fragment',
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

test('the boundary card states what this round can touch', async () => {
  const { BoundaryCard } = await load()
  const tree = render(BoundaryCard({
    boundary: {
      steps: [
        { index: 0, title: '实现', files: ['src/a.js', 'src/b.js'] },
        { index: 1, title: '写说明', files: [] },
      ],
      reads: 'repo',
      network: 'proxy',
      sites: ['registry.npmjs.org', 'github.com'],
      checked: true,
      gaps: [],
    },
  }))
  assert.match(text(tree), /这一轮的边界/)
  assert.match(text(tree), /只写方案里的工作包/)
  assert.match(text(tree), /能读仓库/)
  // 网站清单是平台维护的具体主机，不是“只走代理”这种空话。
  assert.match(text(tree), /能去 2 个开发网站/)
  assert.match(text(tree), /能去哪些网站/)
  assert.match(text(tree), /registry\.npmjs\.org/)
  assert.match(text(tree), /github\.com/)
  assert.match(text(tree), /每一步能写什么/)
  assert.match(text(tree), /实现/)
  assert.match(text(tree), /src\/a\.js、src\/b\.js/)
  assert.match(text(tree), /没有点名的文件/)
  assert.match(text(tree), /本机保护齐全/)
  assert.equal(copyIssueOf(text(tree)), null)
})

test('a delivered round folds the boundary into one quiet line', async () => {
  const { BoundaryCard } = await load()
  const tree = render(BoundaryCard({
    boundary: { steps: [], reads: 'repo', network: 'proxy', sites: [], checked: true, gaps: [] },
    collapsed: true,
  }))
  assert.equal(tree.type, 'details')
  assert.match(String(tree.props.className), /studio-boundary-collapsed/)
  assert.equal(tree.children[0].type, 'summary')
  assert.match(text(tree.children[0]), /这一轮的边界/)
  assert.match(text(tree.children[0]), /本机保护齐全/)
})

test('the card keeps the engine own network apart from the work sites', async () => {
  const { BoundaryCard } = await load()
  const tree = render(BoundaryCard({
    boundary: {
      steps: [],
      reads: 'repo',
      network: 'proxy',
      sites: ['github.com'],
      engineSites: ['chatgpt.com', 'ab.chatgpt.com'],
      checked: true,
      gaps: [],
    },
  }))
  assert.match(text(tree), /能去哪些网站/)
  assert.match(text(tree), /程序自己的网络/)
  assert.match(text(tree), /chatgpt\.com/)
  assert.equal(copyIssueOf(text(tree)), null)
})

test('an unchecked machine says so instead of promising protection', async () => {
  const { BoundaryCard } = await load()
  const tree = render(BoundaryCard({
    boundary: { steps: [], reads: 'repo', network: 'model', checked: false, gaps: [] },
  }))
  assert.match(text(tree), /这台机器的保护还没检查过/)
  assert.match(text(tree), /只连模型/)
  assert.doesNotMatch(text(tree), /本机保护齐全/)
  assert.equal(copyIssueOf(text(tree)), null)
})

test('a machine with gaps names the ones that are incomplete', async () => {
  const { BoundaryCard } = await load()
  const tree = render(BoundaryCard({
    boundary: {
      steps: [],
      reads: 'repo',
      network: 'proxy',
      checked: true,
      gaps: [
        { id: 'strict-read-isolation', label: '严格档读隔离', state: 'unsupported' },
        { id: 'local-listen', label: '本地监听', state: 'degraded' },
      ],
    },
  }))
  assert.match(text(tree), /2 项保护不完整/)
  assert.match(text(tree), /严格档读隔离/)
  assert.match(text(tree), /本地监听（有折扣）/)
  assert.equal(copyIssueOf(text(tree)), null)
})

test('no boundary means no card', async () => {
  const { BoundaryCard } = await load()
  assert.equal(BoundaryCard({ boundary: null }), null)
})

test('the card shows the amendments that widened this room boundary', async () => {
  const { BoundaryCard } = await load()
  const tree = render(BoundaryCard({
    boundary: {
      steps: [],
      reads: 'repo',
      network: 'proxy',
      sites: ['github.com', 'docs.example.com'],
      amendments: [{ host: 'docs.example.com', reason: '要查 API 文档', at: 7 }],
      checked: true,
      gaps: [],
    },
  }))
  assert.match(text(tree), /能去 2 个开发网站/)
  assert.match(text(tree), /边界改过 1 次/)
  assert.match(text(tree), /docs\.example\.com：要查 API 文档/)
  assert.equal(copyIssueOf(text(tree)), null)
})
