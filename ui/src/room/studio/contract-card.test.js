import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const nodeRequire = createRequire(import.meta.url)

const load = async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./contract-card.js', import.meta.url))],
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
  const jsx = (type, props) => ({ type, props: props ?? {}, children: [].concat(props?.children ?? []).flat(Infinity) })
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

const pendingRoom = () => ({
  workRound: {
    contractApproval: 'pending',
    plan: {
      contract: {
        revision: 2,
        outcomes: [
          { id: 'c1', statement: '保留 CJK 扩展区', observable: '㐀 → 㐀' },
          { id: 'c2', statement: '.env 不出现在改动里' },
        ],
        boundaries: ['只改 src/slug.js'],
      },
    },
  },
})

test('the contract card shows the clauses and waits for the person', async () => {
  const { ContractCard } = await load()
  const tree = render(ContractCard({ room: pendingRoom(), onApprove: async () => ({ ok: true }) }))
  const body = text(tree)
  assert.match(body, /这一轮怎么做/)
  assert.match(body, /合同 v2/)
  assert.match(body, /保留 CJK 扩展区/)
  assert.match(body, /看到：㐀 → 㐀/)
  assert.match(body, /边界：只改 src\/slug\.js/)
  assert.match(body, /开始/)
  // 岛的「去处理」靠这个标记找到要人拍板的卡。
  assert.equal(tree.props['data-room-decision'], 'contract')
})

test('the contract card disappears once the contract is approved', async () => {
  const { ContractCard } = await load()
  const room = pendingRoom()
  room.workRound.contractApproval = 'approved'
  assert.equal(ContractCard({ room }), null)
  assert.equal(ContractCard({ room: { workRound: {} } }), null)
})
