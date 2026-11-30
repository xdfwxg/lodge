import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const load = async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./human-gate.js', import.meta.url))],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    write: false,
    external: ['react'],
  })
  const react = {
    createElement: () => null,
    useState: initial => [initial, () => {}],
  }
  const module = { exports: {} }
  runInNewContext(bundle.outputFiles[0].text, {
    module,
    exports: module.exports,
    require: name => {
      if (name === 'react') return react
      throw new Error(`no platform module ${name}`)
    },
  })
  return module.exports
}

const room = () => ({
  state: 'active',
  stages: [{ title: '查机票', state: 'active' }],
  needsYou: { kind: 'decision', stage: 0 },
  lastPlannerDecision: {
    stage: 0,
    kind: 'human',
    verdictId: 'v1',
    judgment: {
      reason: '没有能过验证的查询通道。',
      actionRequired: '需要用户拍板二选一。',
      options: [
        { id: 'accept-current', title: '接受当前版本', detail: '文件里写清最低价未证实', action: 'accept', text: '接受当前版本：文件里写清最低价未证实' },
        { id: 'provide-channel', title: '提供查询通道', detail: '再补齐报价', action: 'rework', text: '提供查询通道：再补齐报价' },
      ],
    },
  },
  messages: [{ id: 'v1', kind: 'verdict', seq: 1, meta: { stage: 0, pass: false } }],
})

test('a human handoff uses structured options, not A/B text', async () => {
  const { humanGateOf } = await load()
  const gate = humanGateOf(room())
  assert.equal(gate.options.length, 2)
  assert.equal(gate.options[0].id, 'accept-current')
  assert.equal(gate.options[0].action, 'accept')
  assert.match(gate.options[0].title, /接受/)
  assert.equal(gate.options[1].id, 'provide-channel')
  assert.equal(gate.options[1].action, 'rework')
  // 验收员退回过也留着“接受”这条路：人选它就是人工放行，平台会记下来。
  assert.equal(gate.rejected, true)
})

test('A/B text alone does not become buttons', async () => {
  const { humanGateOf } = await load()
  const next = room()
  delete next.lastPlannerDecision.judgment.options
  next.lastPlannerDecision.judgment.actionRequired = 'A. 接受  B. 再改'
  assert.equal(humanGateOf(next).options.length, 0)
})

test('the last vote with no qualified verifier becomes a signoff gate with two choices', async () => {
  const { humanGateOf } = await load()
  const gate = humanGateOf({
    state: 'active',
    stages: [{ title: '写一份说明', state: 'active' }],
    needsYou: { kind: 'decision', stage: 0, pendingSignoff: true, label: '这一步的验收没有实测记录' },
  })
  assert.equal(gate.signoff, true)
  assert.equal(gate.options.length, 2)
  assert.equal(gate.options[0].action, 'accept')
  assert.equal(gate.options[1].action, 'rework')
  assert.match(gate.title, /没有实测记录/)
  assert.equal(gate.rejected, false)
})

test('a gate needs the server’s needsYou, not a re-derived stage fact', async () => {
  const { humanGateOf } = await load()
  assert.equal(humanGateOf({
    state: 'active',
    stages: [{ title: '写一份说明', state: 'active' }],
    pendingSignoff: { stage: 0 },
    lastPlannerDecision: { stage: 0, kind: 'human', verdictId: 'v1', judgment: {} },
  }), null)
})

test('a signoff gate explains the missing record, never the bodies', async () => {
  const { humanGateOf } = await load()
  const gate = humanGateOf({
    state: 'active',
    stages: [{ title: '升级依赖', state: 'active' }],
    needsYou: { kind: 'decision', stage: 0, pendingSignoff: true, label: '这一步的验收没有实测记录' },
  })
  assert.match(gate.title, /没有实测记录/)
  assert.doesNotMatch(gate.reason, /独立复核/)
})
