import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const nodeRequire = createRequire(import.meta.url)

const load = async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./transcript.js', import.meta.url))],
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
    useRef: () => ({ current: null }),
    useEffect: () => {},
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
const hasClass = (node, name) => {
  if (node === null || node === undefined || typeof node !== 'object') return false
  if (typeof node.props?.className === 'string' && node.props.className.split(/\s+/).includes(name)) return true
  return (node.children ?? []).some(child => hasClass(child, name))
}

const findClass = (node, name) => {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (typeof node.props?.className === 'string' && node.props.className.split(/\s+/).includes(name)) return node
  for (const child of node.children ?? []) {
    const found = findClass(child, name)
    if (found !== null) return found
  }
  return null
}

const countClass = (node, name) => {
  if (node === null || node === undefined || typeof node !== 'object') return 0
  const own = typeof node.props?.className === 'string' && node.props.className.split(/\s+/).includes(name) ? 1 : 0
  return own + (node.children ?? []).reduce((sum, child) => sum + countClass(child, name), 0)
}

const classSequence = (node, names) => {
  const seen = []
  const walk = current => {
    if (current === null || current === undefined || typeof current !== 'object') return
    const classes = typeof current.props?.className === 'string' ? current.props.className.split(/\s+/) : []
    for (const name of names) if (classes.includes(name)) seen.push(name)
    for (const child of current.children ?? []) walk(child)
  }
  walk(node)
  return seen
}

const members = [{ id: 'lead', name: '规划师', role: 'lead', roleKind: 'planner' }]

const finishedRoom = () => ({
  id: 'room-1',
  name: '设置页保存',
  goal: '保存后刷新仍生效',
  state: 'complete',
  messages: [{ kind: 'chat', id: 'm1', authorId: 'lead', text: '这是工厂里的过程话', ts: 1, seq: 1 }],
  stages: [{
    index: 0,
    title: '实现',
    kind: 'deliverable',
    state: 'passed',
        commands: [],
    verdicts: [],
    changedFiles: [],
  }],
})

const delivery = {
  name: '设置页保存',
  goal: '保存后刷新仍生效',
  stages: [],
  commands: [],
  changedFiles: [],
}

test('the same visible status notice is kept only once, at its latest position', async () => {
  const { dedupeSystemNotices } = await load()
  const notice = (id, text) => ({
    id,
    kind: 'system',
    text,
    meta: { kind: 'notice', show: true },
  })
  const messages = [
    notice('n1', '规划师没有开口，这一步还没开始。'),
    { id: 'chat', kind: 'chat', text: '继续' },
    notice('n2', '规划师没有开口，这一步还没开始。'),
    notice('n3', '这一步需要你补一句上下文。'),
  ]
  assert.deepEqual(
    dedupeSystemNotices(messages).map(message => message.id),
    ['chat', 'n2', 'n3'],
  )
})

test('a finished room keeps the work record open and ends with the result', async () => {
  const { StudioTranscript } = await load()
  const room = finishedRoom()
  const tree = render(StudioTranscript({ room, members, delivery }))
  assert.match(text(tree), /设置页保存/)
  assert.equal(hasClass(tree, 'studio-timeline'), true)
  assert.equal(hasClass(tree, 'studio-process'), false)
  assert.equal(hasClass(tree, 'studio-result'), true)
})

test('only one decision card is shown at a time', async () => {
  const { StudioTranscript } = await load()
  const room = {
    id: 'room-1',
    name: '冲突',
    goal: '把合并冲突处理掉',
    state: 'active',
    messages: [],
    stages: [{ index: 0, title: '实现', kind: 'deliverable', state: 'active' }],
    mergeConflict: { stage: 0, files: ['a.txt'], versions: [] },
    pendingDecision: {
      status: 'open',
      id: 'd1',
      stage: 0,
      question: '选哪个？',
      options: [{ id: 'a', title: 'A' }],
      recommended: 'a',
    },
  }
  const tree = render(StudioTranscript({
    room,
    members,
    onReworkStage: () => {},
    onDecision: () => {},
  }))
  // 合并冲突更靠前：只画它，分叉卡排队并报数量。
  assert.equal(countClass(tree, 'crew-merge-card'), 1)
  assert.equal(countClass(tree, 'crew-decision'), 0)
  assert.match(text(tree), /还有 1 件事等你处理，先处理眼前这个/)

  const single = render(StudioTranscript({
    room: { ...room, mergeConflict: null },
    members,
    onDecision: () => {},
  }))
  assert.equal(countClass(single, 'crew-decision'), 1)
  assert.doesNotMatch(text(single), /还有 .*件事等你处理/)
})

test('the round boundary sits above the timeline and reads the round facts', async () => {
  const { StudioTranscript } = await load()
  const bare = render(StudioTranscript({ room: finishedRoom(), members, delivery }))
  assert.equal(hasClass(bare, 'studio-boundary'), false, '没有边界事实就不画卡')
  const room = {
    ...finishedRoom(),
    workRound: {
      boundary: {
        steps: [{ index: 0, title: '实现', files: ['src/a.js'] }],
        reads: 'repo',
        network: 'proxy',
        checked: true,
        gaps: [],
      },
    },
  }
  const tree = render(StudioTranscript({ room, members, delivery }))
  assert.equal(hasClass(tree, 'studio-boundary'), true)
  assert.equal(hasClass(tree, 'studio-boundary-collapsed'), true)
  assert.match(text(tree), /这一轮的边界/)
  assert.match(text(tree), /只写方案里的工作包 · 能读仓库 · 只走代理/)
  assert.match(text(tree), /本机保护齐全/)
})

test('a summary and a duplicate conclusion stay out of the result path', async () => {
  const { StudioTranscript } = await load()
  const room = {
    ...finishedRoom(),
    messages: [
      { id: 'c1', kind: 'conclusion', authorId: 'lead', text: '已交付：设置页保存', ts: 1, seq: 1 },
      { id: 'late', kind: 'chat', authorId: 'lead', text: '这一步通过了，下一步由你确认', ts: 2, seq: 2 },
    ],
  }
  const tree = render(StudioTranscript({ room, members, delivery }))
  assert.doesNotMatch(text(tree), /下一步由你确认/)
  assert.doesNotMatch(text(tree), /已交付：设置页保存/)
})

test('a room still at work keeps the transcript on screen', async () => {
  const { StudioTranscript } = await load()
  const room = {
    ...finishedRoom(),
    state: 'active',
    stages: [{ ...finishedRoom().stages[0], state: 'active' }],
  }
  const tree = render(StudioTranscript({ room, members, delivery: null }))
  assert.equal(hasClass(tree, 'studio-timeline'), true)
  assert.doesNotMatch(text(tree), /工作记录/)
})

test('the result card waits until the round is finished', async () => {
  const { StudioTranscript } = await load()
  const active = render(StudioTranscript({
    room: {
      ...finishedRoom(),
      state: 'active',
      stages: [{ ...finishedRoom().stages[0], state: 'active' }],
    },
    members,
    delivery,
  }))
  assert.equal(hasClass(active, 'crew-msg-conclusion'), false)
  assert.doesNotMatch(text(active), /这次做出来的/)
  const finished = render(StudioTranscript({ room: finishedRoom(), members, delivery }))
  assert.equal(hasClass(finished, 'crew-msg-conclusion'), true)
})

test('a one-click rework reads as the room acting, not as words the user typed', async () => {
  const { StudioTranscript } = await load()
  const room = {
    ...finishedRoom(),
    state: 'active',
    goal: '',
    stages: [{ ...finishedRoom().stages[0], state: 'active' }],
    messages: [{
      id: 'm2',
      kind: 'rework',
      authorId: 'you',
      text: '你让这一步重新做了一遍。',
      ts: 2,
      seq: 2,
      meta: { stage: 0, auto: true },
    }],
  }
  const tree = render(StudioTranscript({ room, members, delivery: null }))
  assert.match(text(tree), /你让这一步重新做了一遍/)
  assert.equal(hasClass(tree, 'bt-ububble'), false)
})

test('a studio room shows the pending approval instead of only a badge', async () => {
  const { StudioTranscript } = await load()
  const room = {
    ...finishedRoom(),
    state: 'active',
    stages: [{ ...finishedRoom().stages[0], state: 'active' }],
    approvals: [{
      id: 'a1',
      state: 'pending',
      label: '访问网络',
      summary: 'WebSearch',
      memberName: '研究员',
      scope: { stage: 0, floor: -1, assignment: null },
    }],
  }
  const tree = render(StudioTranscript({ room, members, delivery: null, onApproval: () => {} }))
  assert.equal(hasClass(tree, 'crew-approval'), true)
  assert.match(text(tree), /可以做/)
  assert.match(text(tree), /访问网络/)
})

test('a handoff item is the sender speaking to the next member', async () => {
  const { StudioTranscript } = await load()
  const room = {
    ...finishedRoom(),
    state: 'active',
    stages: [{ ...finishedRoom().stages[0], state: 'active' }],
    items: [
      { id: 'h1', kind: 'handoff', from: 'lead', to: ['worker'], text: '@执行官 第 1 步「姓名缩写」交给你。', at: 1, seq: 1, status: 'done' },
    ],
    messages: [],
  }
  const roster = [
    { id: 'lead', name: '规划师', role: 'lead', roleKind: 'planner' },
    { id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' },
  ]
  const tree = render(StudioTranscript({ room, members: roster, delivery: null }))
  assert.equal(hasClass(tree, 'crew-process-line'), false)
  assert.ok(countClass(tree, 'crew-msg-wrap') > 0)
  assert.equal(hasClass(tree, 'crew-system'), false)
})

test('consecutive messages from one member share one speaker line', async () => {
  const { StudioTranscript } = await load()
  const room = {
    ...finishedRoom(),
    state: 'active',
    stages: [{ ...finishedRoom().stages[0], state: 'active' }],
    messages: [
      { id: 'c1', kind: 'chat', authorId: 'worker', text: '第一句', ts: 1, seq: 1 },
      { id: 'c2', kind: 'chat', authorId: 'worker', text: '第二句', ts: 2, seq: 2 },
    ],
  }
  const roster = [...members, { id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' }]
  const tree = render(StudioTranscript({ room, members: roster, delivery: null }))
  assert.equal(countClass(tree, 'crew-speaker'), 1)
  assert.equal(countClass(tree, 'crew-msg'), 2)
})

test('the room goal is the user speaking on the right', async () => {
  const { StudioTranscript } = await load()
  const room = {
    ...finishedRoom(),
    state: 'active',
    goal: '在项目根目录新建 hello.txt',
    workRound: { id: 'round-1', goal: '在项目根目录新建 hello.txt', startedAt: 1 },
    stages: [{ ...finishedRoom().stages[0], state: 'active' }],
    messages: [],
  }
  const tree = render(StudioTranscript({ room, members, delivery: null }))
  assert.equal(hasClass(tree, 'crew-human'), true)
  assert.equal(hasClass(tree, 'bt-ububble'), true)
})

test('the engine sits beside the member name, not in place of it', async () => {
  const { StudioTranscript } = await load()
  const room = {
    ...finishedRoom(),
    state: 'active',
    stages: [{ ...finishedRoom().stages[0], state: 'active' }],
    items: [
      { id: 'h1', kind: 'handoff', from: 'lead', to: ['worker'], text: '@执行官 交给你。', at: 1, seq: 1, status: 'done' },
    ],
    messages: [],
  }
  const roster = [
    { id: 'lead', name: '规划师', role: 'lead', roleKind: 'planner', body: { engine: 'pi' } },
    { id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor', body: { engine: 'claude' } },
  ]
  const tree = render(StudioTranscript({
    room,
    members: roster,
    engines: [{ id: 'pi', name: 'Pi' }, { id: 'claude', name: 'Claude' }],
    delivery: null,
  }))
  const shown = text(tree)
  assert.match(shown, /规划师/)
  assert.match(shown, /Pi/)
  assert.match(shown, /执行官/)
})

test('the item chain drives the timeline and drops a message without an item', async () => {
  const { StudioTranscript } = await load()
  const room = {
    ...finishedRoom(),
    state: 'active',
    stages: [{ title: '实现', kind: 'deliverable', state: 'active', stepId: 'goal-1:step-0' }],
    members: [
      { id: 'lead', name: '规划师', role: 'lead', roleKind: 'planner' },
      { id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' },
      { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier' },
    ],
    items: [
      { id: 'h1', kind: 'handoff', actor: 'lead', from: 'lead', to: ['worker'], summary: '@执行官 第 1 步「实现」交给你。', at: 2, seq: 2, status: 'done', stepId: 'goal-1:step-0' },
      { id: 'e1', kind: 'work', actor: 'worker', detailRef: { kind: 'message', id: 'e1' }, at: 3, seq: 3, status: 'done' },
      { id: 'v1', kind: 'review', actor: 'verifier', detailRef: { kind: 'message', id: 'v1' }, at: 5, seq: 5, status: 'done' },
    ],
    messages: [
      { id: 'a1', kind: 'activity', authorId: 'worker', text: 'bash', ts: 3, seq: 3, ok: true, tool: { name: 'bash' } },
      { id: 'e1', kind: 'evidence', authorId: 'worker', text: '交回 hello.txt', ts: 3, seq: 3, meta: { stage: 0, kind: 'result' } },
      { id: 'v1', kind: 'verdict', authorId: 'verifier', text: 'PASS', ts: 5, seq: 5, meta: { stage: 0, pass: true } },
      { id: 'x1', kind: 'chat', authorId: 'executor', text: 'file-write-create /tmp/x', ts: 6, seq: 6 },
    ],
  }
  const roster = [
    ...members,
    { id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' },
    { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier' },
  ]
  const tree = render(StudioTranscript({ room, members: roster, delivery: null }))
  assert.ok(countClass(tree, 'crew-msg-wrap') > 0)
  assert.match(text(tree), /规划师/)
  assert.doesNotMatch(text(tree), /file-write-create/)
  assert.match(text(tree), /这一步做过的操作|执行官 · bash/)
})

test('a long chain folds past steps and counts the future ones', async () => {
  const { StudioTranscript } = await load()
  const room = {
    ...finishedRoom(),
    state: 'active',
    stages: [
      { title: '实现', kind: 'deliverable', state: 'passed', stepId: 'step-0' },
      { title: '补测试', kind: 'deliverable', state: 'active', stepId: 'step-1' },
      { title: '收尾', kind: 'deliverable', state: 'pending', stepId: 'step-2' },
    ],
    members: [{ id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' }],
    items: [
      { id: 'w0', kind: 'work', actor: 'worker', stepId: 'step-0', detailRef: { kind: 'message', id: 'm0' }, at: 2, seq: 2, status: 'done' },
      { id: 'w1', kind: 'work', actor: 'worker', stepId: 'step-1', detailRef: { kind: 'message', id: 'm1' }, at: 4, seq: 4, status: 'done' },
    ],
    messages: [
      { id: 'm0', kind: 'chat', authorId: 'worker', text: '过去步骤的话', ts: 2, seq: 2, meta: { stage: 0 } },
      { id: 'm1', kind: 'chat', authorId: 'worker', text: '当前步骤的话', ts: 4, seq: 4, meta: { stage: 1 } },
    ],
  }
  const tree = render(StudioTranscript({ room, members: room.members, delivery: null }))
  assert.match(text(tree), /第 1 步「实现」的记录已收起/)
  assert.match(text(tree), /后面还有 1 步/)
  assert.equal(hasClass(tree, 'crew-step-history'), true)
})

test('a past handoff stays visible while its other records fold', async () => {
  const { StudioTranscript } = await load()
  const room = {
    ...finishedRoom(),
    state: 'active',
    stages: [
      { title: '实现', kind: 'deliverable', state: 'passed', stepId: 'step-0' },
      { title: '补测试', kind: 'deliverable', state: 'active', stepId: 'step-1' },
    ],
    members: [{ id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' }],
    items: [
      { id: 'h0', kind: 'handoff', actor: 'worker', from: 'worker', to: ['worker'], stepId: 'step-0', stepTitle: '实现', summary: '@执行官 第 1 步「实现」交给你。', at: 1, seq: 1, status: 'done' },
      { id: 'w0', kind: 'work', actor: 'worker', stepId: 'step-0', detailRef: { kind: 'message', id: 'm0' }, at: 2, seq: 2, status: 'done' },
      { id: 'w1', kind: 'work', actor: 'worker', stepId: 'step-1', detailRef: { kind: 'message', id: 'm1' }, at: 4, seq: 4, status: 'done' },
    ],
    messages: [
      { id: 'm0', kind: 'chat', authorId: 'worker', text: '过去的工作', ts: 2, seq: 2, meta: { stage: 0 } },
      { id: 'm1', kind: 'chat', authorId: 'worker', text: '当前步骤', ts: 4, seq: 4, meta: { stage: 1 } },
    ],
  }
  const tree = render(StudioTranscript({ room, members: room.members, delivery: null }))
  function findHistory(node) {
    if (node === null || node === undefined || typeof node !== 'object') return null
    if (typeof node.type === 'string' && node.type === 'details'
      && typeof node.props?.className === 'string'
      && node.props.className.includes('crew-step-history')) return node
    for (const child of node.children ?? []) {
      const hit = findHistory(child)
      if (hit !== null) return hit
    }
    return null
  }
  const history = findHistory(tree)
  assert.ok(history)
  assert.match(text(history), /第 1 步「实现」的记录已收起/)
  // 交接卡不在这份折叠记录里：它在外面，始终显性。
  assert.match(text(tree), /执行官/)
})

test('a late activity stays after the handoff that called it', async () => {
  const { StudioTranscript } = await load()
  const room = {
    ...finishedRoom(),
    state: 'active',
    stages: [{ ...finishedRoom().stages[0], state: 'active' }],
    items: [
      { id: 'h1', kind: 'handoff', from: 'lead', to: ['verifier'], text: '@验收员 第 1 步「实现」结果好了，请复核。', at: 1, seq: 1, status: 'done' },
    ],
    messages: [
      {
        kind: 'activity', id: 'a1', authorId: 'verifier', seq: 2, ts: 100, ok: true,
        text: "验收员's recent-work brief", tool: { name: "验收员's recent-work brief" },
      },
    ],
  }
  const roster = [...members, { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier' }]
  const tree = render(StudioTranscript({ room, members: roster, delivery: null }))
  const sequence = classSequence(tree, ['crew-msg-wrap', 'crew-process'])
  assert.ok(sequence.includes('crew-msg-wrap'))
  assert.ok(sequence.includes('crew-process'))
  assert.ok(sequence.indexOf('crew-msg-wrap') < sequence.indexOf('crew-process'))
})

test('tool calls sit in the timeline as one folded row per run', async () => {
  const { StudioTranscript } = await load()
  const room = {
    id: 'room-process',
    name: '过程',
    goal: '把事做完',
    state: 'active',
    assignments: [{ id: 'a1', toMemberId: 'worker' }],
    stages: [{ index: 0, title: '实现', kind: 'deliverable', state: 'active' }],
    messages: [
      { id: 'c1', kind: 'chat', authorId: 'worker', text: '我先看看。', ts: Date.now() - 10_000, seq: 1 },
      { id: 't1', kind: 'activity', authorId: 'worker', text: 'Read', ts: Date.now() - 9_000, seq: 2, meta: { ok: true, action: 'read', target: 'README.md' } },
      { id: 't2', kind: 'activity', authorId: 'worker', text: 'Bash', ts: Date.now() - 8_000, seq: 3, meta: { ok: true, action: 'exec', detail: 'npm test' } },
      { id: 'c2', kind: 'chat', authorId: 'worker', text: '做完了。', ts: Date.now() - 7_000, seq: 4 },
    ],
    members: [{ id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' }],
  }
  const tree = render(StudioTranscript({ room, members: room.members }))
  assert.equal(hasClass(tree, 'crew-process'), true)
  assert.equal(hasClass(tree, 'crew-tool-table'), true)
  const flat = text(tree)
  assert.match(flat, /执行官 · 跑了 1 条命令/)
  assert.match(flat, /读了 README.md/)
  assert.match(flat, /跑了 npm test/)
})

test('the folded summary does not drop a submitted verdict', async () => {
  const { StudioTranscript } = await load()
  const room = {
    id: 'room-process-gate',
    name: '过程',
    goal: '把事做完',
    state: 'active',
    assignments: [{ id: 'a1', toMemberId: 'worker' }],
    stages: [{ index: 0, title: '实现', kind: 'deliverable', state: 'active' }],
    messages: [
      { id: 't1', kind: 'activity', authorId: 'worker', text: 'Bash', ts: Date.now() - 9_000, seq: 1, meta: { ok: true, action: 'exec', detail: 'node tools/check.mjs' } },
      { id: 't2', kind: 'activity', authorId: 'worker', text: 'submit_work', ts: Date.now() - 8_000, seq: 2, meta: { ok: true, action: 'gate' } },
    ],
    members: [{ id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' }],
  }
  const tree = render(StudioTranscript({ room, members: room.members }))
  // 过程组是新说话人的第一件事：名字在它上面的说话人行里，摘要不再重复一次。
  assert.equal(countClass(tree, 'crew-speaker'), 1)
  const process = findClass(tree, 'crew-process')
  assert.match(text(process), /跑了 1 条命令，提交了 1 次判定/)
  assert.doesNotMatch(text(process), /执行官 · /)
})

test('a longer run folds into commands, files and a diff summary', async () => {
  const { StudioTranscript } = await load()
  const room = {
    id: 'room-process-diff',
    name: '过程',
    goal: '把事做完',
    state: 'active',
    assignments: [{ id: 'a1', toMemberId: 'worker' }],
    stages: [{ index: 0, title: '实现', kind: 'deliverable', state: 'active' }],
    messages: [
      { id: 't1', kind: 'activity', authorId: 'worker', text: 'Bash', ts: Date.now() - 9_000, seq: 1, meta: { ok: true, action: 'exec', detail: 'npm test' } },
      { id: 't2', kind: 'activity', authorId: 'worker', text: 'Bash', ts: Date.now() - 8_000, seq: 2, meta: { ok: true, action: 'exec', detail: 'npm run build' } },
      { id: 't3', kind: 'activity', authorId: 'worker', text: 'Edit', ts: Date.now() - 7_000, seq: 3, meta: { ok: true, action: 'write', target: 'src/a.js' } },
      { id: 'e1', kind: 'evidence', authorId: 'worker', text: '完成了', ts: Date.now() - 6_000, seq: 4, meta: { diff: '+one\n+two\n+three\n-old\n', files: ['src/a.js'] } },
    ],
    members: [{ id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' }],
  }
  const tree = render(StudioTranscript({ room, members: room.members }))
  const flat = text(findClass(tree, 'crew-process'))
  assert.match(text(findClass(tree, 'crew-speaker')), /执行官/)
  assert.match(flat, /跑了 2 条命令，改了 1 个文件/)
  assert.match(flat, /\+3/)
  assert.match(flat, /−1/)
  assert.equal(hasClass(tree, 'crew-process-chevron'), true)
})

test('a member’s first tool run comes after their speaker, not before it', async () => {
  const { StudioTranscript } = await load()
  const room = {
    id: 'room-process-order',
    name: '过程',
    goal: '把事做完',
    state: 'active',
    workRound: { id: 'round-1', goal: '把事做完', startedAt: 1 },
    assignments: [{ id: 'a1', toMemberId: 'worker' }],
    stages: [{ index: 0, title: '实现', kind: 'deliverable', state: 'active' }],
    messages: [
      { id: 'c0', kind: 'chat', authorId: 'lead', text: '@执行官 交给你。', ts: 1_000, seq: 1 },
      { id: 't1', kind: 'activity', authorId: 'worker', text: 'Bash', ts: 2_000, seq: 2, meta: { ok: true, action: 'exec', detail: 'npm test' } },
      { id: 'c1', kind: 'chat', authorId: 'worker', text: '已经交回。', ts: 3_000, seq: 3 },
    ],
  }
  const roster = [...members, { id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' }]
  const tree = render(StudioTranscript({ room, members: roster, delivery: null }))
  // 归位：先有执行官这一块，工具运行在这一块下面；后面的交回话接着这行说。
  const sequence = classSequence(tree, ['crew-speaker', 'crew-process'])
  assert.deepEqual(sequence.slice(-2), ['crew-speaker', 'crew-process'])
  const speakers = classSequence(tree, ['crew-speaker']).length
  assert.equal(speakers, 2)
  const process = findClass(tree, 'crew-process')
  assert.match(text(process), /跑了 1 条命令/)
  assert.doesNotMatch(text(process), /执行官 · /)
})

test('the same speaker-first order holds for the planner and the verifier', async () => {
  const { StudioTranscript } = await load()
  const roster = [
    { id: 'lead', name: '规划师', role: 'lead', roleKind: 'planner' },
    { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier' },
  ]
  for (const member of roster) {
    const room = {
      id: `room-process-order-${member.id}`,
      name: '过程',
      goal: '把事做完',
      state: 'active',
      stages: [{ index: 0, title: '实现', kind: 'deliverable', state: 'active' }],
      messages: [
        { id: 't1', kind: 'activity', authorId: member.id, text: 'Bash', ts: 2_000, seq: 1, meta: { ok: true, action: 'exec', detail: 'npm test' } },
      ],
    }
    const tree = render(StudioTranscript({ room, members: roster, delivery: null }))
    assert.deepEqual(classSequence(tree, ['crew-speaker', 'crew-process']), ['crew-speaker', 'crew-process'])
    assert.match(text(findClass(tree, 'crew-speaker')), new RegExp(member.name))
    assert.doesNotMatch(text(findClass(tree, 'crew-process')), new RegExp(`${member.name} · `))
  }
})

test('earlier runs of the same goal fold into one history line', async () => {
  const { StudioTranscript } = await load()
  const room = finishedRoom()
  room.workRound = { id: 'round-2', goalId: 'goal-1', goal: room.goal, status: 'completed' }
  room.rounds = [
    { id: 'round-1', goalId: 'goal-1', status: 'completed' },
    { id: 'round-2', goalId: 'goal-1', status: 'completed' },
  ]
  let opened = 0
  const tree = render(StudioTranscript({
    room,
    members,
    delivery,
    onHistory: () => { opened += 1 },
  }))
  const fold = findClass(tree, 'crew-history-fold')
  assert.ok(fold)
  assert.equal(text(fold), '这件事之前做过 1 次 · 看历史')
  fold.props.onClick()
  assert.equal(opened, 1)
})

test('a goal without earlier runs has no history fold', async () => {
  const { StudioTranscript } = await load()
  const room = finishedRoom()
  room.workRound = { id: 'round-1', goalId: 'goal-1', goal: room.goal, status: 'completed' }
  room.rounds = [{ id: 'round-1', goalId: 'goal-1', status: 'completed' }]
  const tree = render(StudioTranscript({ room, members, delivery, onHistory: () => {} }))
  assert.equal(findClass(tree, 'crew-history-fold'), null)
})

test('a room with earlier messages offers to load them', async () => {
  const { StudioTranscript } = await load()
  let loaded = 0
  const tree = render(StudioTranscript({
    room: finishedRoom(),
    members,
    delivery,
    hasEarlier: true,
    onLoadEarlier: () => { loaded += 1 },
  }))
  const button = findClass(tree, 'crew-history-fold')
  assert.ok(button)
  assert.equal(text(button), '加载更早的记录')
  button.props.onClick()
  assert.equal(loaded, 1)
  assert.equal(findClass(render(StudioTranscript({ room: finishedRoom(), members, delivery })), 'crew-history-fold'), null)
})

test('a new goal still shows the way to older goals', async () => {
  const { StudioTranscript } = await load()
  const room = finishedRoom()
  room.workRound = { id: 'round-3', goalId: 'goal-3', goal: '新目标', status: 'completed' }
  room.rounds = [
    { id: 'round-1', goalId: 'goal-1', status: 'completed' },
    { id: 'round-2', goalId: 'goal-2', status: 'completed' },
    { id: 'round-3', goalId: 'goal-3', status: 'completed' },
  ]
  let opened = 0
  const tree = render(StudioTranscript({
    room,
    members,
    delivery,
    onHistory: () => { opened += 1 },
  }))
  const fold = findClass(tree, 'crew-history-fold')
  assert.ok(fold)
  assert.equal(text(fold), '更早的目标 2 个 · 看历史')
  fold.props.onClick()
  assert.equal(opened, 1)
})

test('messages loaded from an earlier round are not put under the current steps', async () => {
  const { itemsTimelineOf } = await load()
  const stages = [{ stepId: 'step-current', title: '当前步骤', activatedAt: 1000 }]
  const old = {
    id: 'old',
    kind: 'activity',
    workRoundId: 'round-1',
    ts: 500,
    seq: 1,
    meta: { stage: 0, action: 'exec', ok: true, detail: 'old tool' },
  }
  const now = {
    id: 'now',
    kind: 'activity',
    workRoundId: 'round-2',
    ts: 1500,
    seq: 2,
    meta: { stage: 0, action: 'exec', ok: true, detail: 'now tool' },
  }
  const selected = itemsTimelineOf({ items: [], messages: [old, now], stages, currentRoundId: 'round-2' })
  assert.equal(selected.find(message => message.id === 'old').stepId, undefined)
  assert.equal(selected.find(message => message.id === 'now').stepId, 'step-current')
})
