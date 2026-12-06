import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const nodeRequire = createRequire(import.meta.url)

const load = async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./plan-block-card.js', import.meta.url))],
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
  const module = { exports: {} }
  runInNewContext(bundle.outputFiles[0].text, {
    module,
    exports: module.exports,
    require: name => {
      if (name === 'react') return react
      if (name === 'react/jsx-runtime') return { Fragment: 'fragment', jsx: react.createElement, jsxs: react.createElement, jsxDEV: react.createElement }
      if (name.startsWith('node:')) return nodeRequire(name)
      throw new Error(`no platform module ${name}`)
    },
    Intl,
    Date,
  })
  return module.exports
}

const render = node => (node === null || typeof node !== 'object' ? node : { ...node, children: (node.children ?? []).map(render) })
const text = node => (node === null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : (node.children ?? []).map(text).join(''))
const button = (node, label) => {
  if (node === null || typeof node !== 'object') return null
  if (node.type === 'button' && text(node) === label) return node
  for (const child of node.children ?? []) {
    const hit = button(child, label)
    if (hit !== null) return hit
  }
  return null
}

const room = (fix, plain = '方案没说清这几个文件是这一步要产出的，还是只读的：assets/bird-fixed.png。') => ({
  planBlock: { plain, fix, technical: 'plan.inputs …', at: 1 },
})

test('a planner-side failure gives the user one button that sends the retry for them', async () => {
  const { PlanBlockCard } = await load()
  const sent = []
  const tree = render(PlanBlockCard({ room: room('planner'), onSend: value => sent.push(value), onStop: () => {} }))
  const body = text(tree)
  assert.match(body, /方案没通过/)
  assert.match(body, /assets\/bird-fixed\.png/)
  assert.match(body, /再提交一版/)
  // 卡片只说人话：技术字段不上界面。
  assert.doesNotMatch(body, /plan\.inputs|工作包/)
  button(tree, '让它再改一版').props.onClick()
  assert.deepEqual(sent, ['方案按刚才的原因再改一版，不要再问我。'])
})

test('a goal-side failure asks the user to add a sentence instead of resending blindly', async () => {
  const { PlanBlockCard } = await load()
  const sent = []
  let focused = 0
  const tree = render(PlanBlockCard({ room: room('goal'), onSend: value => sent.push(value), onSupplement: () => { focused += 1 } }))
  assert.match(text(tree), /补充一句/)
  assert.match(text(tree), /目标要改一句/)
  button(tree, '补充一句').props.onClick()
  assert.equal(focused, 1)
  assert.deepEqual(sent, [])
})

test('a machine-side failure offers a retry only after the machine is fixed', async () => {
  const { PlanBlockCard } = await load()
  const sent = []
  const tree = render(PlanBlockCard({ room: room('machine'), onSend: value => sent.push(value) }))
  assert.match(text(tree), /修好/)
  button(tree, '修好了，再试一版').props.onClick()
  assert.equal(sent.length, 1)
})

test('the same reason coming back says another round may not be enough', async () => {
  const { PlanBlockCard } = await load()
  const tree = render(PlanBlockCard({ room: { planBlock: { plain: '文件没归类：hello.txt。', fix: 'planner', repeated: true } } }))
  assert.match(text(tree), /同一条原因又出现了/)
  assert.match(text(tree), /补充目标/)
})

test('the card stays out of the way when nothing is blocked', async () => {
  const { PlanBlockCard } = await load()
  assert.equal(PlanBlockCard({ room: {} }), null)
  assert.equal(PlanBlockCard({ room: { planBlock: { fix: 'planner' } } }), null)
})
