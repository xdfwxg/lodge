import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))

const applicationFiles = [
  'rooms/create/create.js',
  'rooms/create/input.js',
  'rooms/studio/runtime/start.js',
  'rooms/create/record.js',
  'rooms/create/workspace.js',
  'rooms/create/provision.js',
  'rooms/studio/runtime/complete.js',
  'service.js',
  'service-queries.js',
  'rooms/studio/runtime/service-stages.js',
  'rooms/live/live.js',
  'rooms/kinds.js',
  'rooms/chat/runtime.js',
  'rooms/chat/kind.js',
  'rooms/chat/facade.js',
  'rooms/chat/projection.js',
  'rooms/chat/scheduler.js',
  'rooms/chat/service.js',
  'rooms/studio/runtime/runtime.js',
  'rooms/studio/runtime/kind.js',
  'rooms/studio/runtime/prompts.js',
  'kernel/live/bus.js',
  'kernel/live/projection.js',
  'kernel/live/refresh.js',
  'kernel/live/approvals.js',
  'kernel/live/sync.js',
  'rooms/studio/runtime/turns.js',
  'rooms/studio/runtime/result.js',
  'rooms/studio/delivery/integration.js',
  'rooms/studio/runtime/review.js',
  'rooms/studio/runtime/stage.js',
  'rooms/studio/runtime/turn-state.js',
  'rooms/studio/runtime/workspace.js',
  'rooms/studio/delivery/delivery.js',
  'rooms/studio/acceptance/gates.js',
  'rooms/studio/acceptance/verifiers.js',
  'rooms/studio/plan/stage-plan.js',
  'rooms/studio/plan/progress.js',
  'rooms/studio/delivery/member-handoff.js',
  'rooms/studio/delivery/human-handoff.js',
  'workspace/gc.js',
  'presentation.js',
]

const forbiddenDependencies = [
  'crew-ports.js',
  'store.js',
  'engine.js',
  'base.js',
  'room-repo.js',
  'members/env.js',
  'paths.js',
  'project.js',
  'template-store.js',
  'room-template-store.js',
  'skill-store.js',
  'lock.js',
  'workspace/git.js',
  'workspace/direct.js',
  'workspace/plain.js',
  'system-open.js',
  'system-dialog.js',
]

const walk = dir => readdirSync(join(root, dir)).flatMap(name => {
  const path = join(dir, name)
  return statSync(join(root, path)).isDirectory() ? walk(path) : [path]
})

test('the chat kernel never depends on a concrete room engine', () => {
  for (const file of walk('kernel')) {
    if (!file.endsWith('.js') || file.endsWith('.test.js')) continue
    const text = readFileSync(join(root, file), 'utf8')
    assert.doesNotMatch(text, /from\s+['"][^'"]*rooms\/(chat|studio)\//, `${file} imports a concrete room engine`)
  }
})

test('room engines never import each other', () => {
  for (const file of walk('rooms/chat')) {
    if (!file.endsWith('.js') || file.endsWith('.test.js')) continue
    assert.doesNotMatch(readFileSync(join(root, file), 'utf8'), /from\s+['"][^'"]*rooms\/studio\//, `${file} imports the studio engine`)
  }
  for (const file of walk('rooms/studio')) {
    if (!file.endsWith('.js') || file.endsWith('.test.js')) continue
    assert.doesNotMatch(readFileSync(join(root, file), 'utf8'), /from\s+['"][^'"]*rooms\/chat\//, `${file} imports the chat engine`)
  }
})

test('the generic room actions do not import a concrete room engine', () => {
  // 房型处理器由组合根注入；通用动作层只按动作名分派。
  const text = readFileSync(join(root, 'actions/room-actions.js'), 'utf8')
  assert.doesNotMatch(text, /from\s+['"][^'"]*rooms\/(chat|studio)\//, 'room-actions.js imports a concrete room engine')
})

test('application modules depend on ports, not concrete adapters', () => {
  for (const file of applicationFiles) {
    const text = readFileSync(join(root, file), 'utf8')
    for (const dependency of forbiddenDependencies) {
      const pattern = new RegExp(`from\\s+['"](?:\\.{1,2}/)*${dependency.replaceAll('.', '\\.')}['"]`)
      assert.doesNotMatch(text, pattern, `${file} imports concrete dependency ${dependency}`)
    }
    assert.doesNotMatch(text, /from\s+['"]node:fs['"]/, `${file} imports node:fs directly`)
  }
})

test('studio decision layers stay pure: no timers, turn state, writes or sends', () => {
  for (const dir of ['rooms/studio/plan', 'rooms/studio/acceptance']) {
    for (const file of walk(dir)) {
      if (!file.endsWith('.js') || file.endsWith('.test.js')) continue
      const text = readFileSync(join(root, file), 'utf8')
      assert.doesNotMatch(text, /\bsetTimeout\s*\(|\bsetInterval\s*\(/, `${file} owns a timer`)
      assert.doesNotMatch(text, /createLiveTurns|createTurnState|entry\.turns/, `${file} owns turn state`)
      assert.doesNotMatch(text, /\bstore\.(update|write|append|close|create|read|finish|start)/, `${file} writes the store`)
      assert.doesNotMatch(text, /sendToMember|\bengine\./, `${file} sends messages or drives the engine`)
      assert.doesNotMatch(text, /\b(writeFileSync|mkdirSync|rmSync|renameSync|appendFileSync)\s*\(/, `${file} writes files`)
    }
  }
})

test('pure studio layers never reach into runtime or process I/O', () => {
  // 关键词黑名单挡不住“换个写法”：纯层只要 import 了 runtime 或进程 I/O，
  // 就已经能做副作用了。suite-run 曾经就这么藏在 plan/ 里跑命令。
  for (const dir of ['rooms/studio/plan', 'rooms/studio/acceptance']) {
    for (const file of walk(dir)) {
      if (!file.endsWith('.js') || file.endsWith('.test.js')) continue
      const text = readFileSync(join(root, file), 'utf8')
      assert.doesNotMatch(text, /from\s+['"][^'"]*\/runtime\//, `${file} imports runtime (effects)`)
      assert.doesNotMatch(
        text,
        /from\s+['"]node:(child_process|fs|http|https|net|worker_threads)['"]/,
        `${file} imports process I/O`,
      )
    }
  }
})

test('timer holders are a closed list', () => {
  // 定时器本身不是罪；但每一处都要写明为什么在等，不能悄悄长出新的一处。
  // 存活判断只归 supervisor.js；标了「待事件化」的是已知缺口，事件化后从这里删掉。
  const allowed = new Map([
    ['supervisor.js', '监督面：唯一的存活时钟'],
    ['base-cursor.js', '基座游标落盘防抖'],
    ['kernel/live/approvals.js', '审批超时（业务动作，不判活）'],
    ['kernel/live/bus.js', '流式输出合并防抖'],
    ['rooms/chat/scheduler.js', '交互式提问的超时（排到谁发言不设时限）'],
    ['rooms/live/live.js', '房间重连退避'],
    ['rooms/lodge.js', '连接重试退避'],
    ['rooms/scheduler.js', '持久工作项定时（业务动作）'],
  ])
  const holders = walk('.')
    .filter(file => file.endsWith('.js') && !file.endsWith('.test.js'))
    .filter(file => /setTimeout|setInterval/.test(readFileSync(join(root, file), 'utf8')))
    .sort()
  assert.deepEqual(holders, [...allowed.keys()].sort(), `新的定时器要先登记并写明理由：${holders.join('、')}`)
})

test('only the supervisor emits liveness facts', () => {
  // nudge / pause / dispatch-missing 是判活的结果；房间只读事实，不生产。
  const emitters = walk('.')
    .filter(file => file.endsWith('.js') && !file.endsWith('.test.js'))
    .filter(file => /\bemit\(\s*['"](?:nudge|pause|dispatch-missing)['"]/.test(readFileSync(join(root, file), 'utf8')))
  assert.deepEqual(emitters, ['supervisor.js'], `判活事实只允许 supervisor.js 产出：${emitters.join('、')}`)
})

test('only the supervisor reads heartbeat fields', () => {
  // 心跳是存活事实：房间和适配层只转发，不解读；判活只有监督面一处。
  const readers = walk('.')
    .filter(file => file.endsWith('.js') && !file.endsWith('.test.js'))
    .filter(file => /modelRequestOpen|toolRunning|lastOutputAt/.test(readFileSync(join(root, file), 'utf8')))
  assert.deepEqual(readers, ['supervisor.js'], `心跳字段只允许 supervisor.js 读取：${readers.join('、')}`)
})

test('the chat host stays inside the chat room', () => {
  for (const file of walk('rooms/studio')) {
    if (!file.endsWith('.js') || file.endsWith('.test.js')) continue
    assert.doesNotMatch(
      readFileSync(join(root, file), 'utf8'),
      /chatHost|hostLabel/,
      `${file} reaches into the chat host`,
    )
  }
})

test('business files never resolve base names or addresses', () => {
  const businessFiles = [
    'rooms/studio/delivery/handoff.js',
    'rooms/studio/runtime/prompts.js',
    'rooms/studio/runtime/start.js',
    'rooms/studio/runtime/review.js',
    'rooms/studio/runtime/stage.js',
    'rooms/studio/runtime/turns.js',
    'rooms/chat/scheduler.js',
  ]
  for (const file of businessFiles) {
    const text = readFileSync(join(root, file), 'utf8')
    assert.doesNotMatch(
      text,
      /memberSurfaceName|memberAddress|hostAddress|toBaseMentions|toDisplayMentions/,
      `${file} resolves a base address instead of naming a member`,
    )
  }
})

test('the chat scheduler depends on the transport port, not runtime history', () => {
  const text = readFileSync(join(root, 'rooms/chat/scheduler.js'), 'utf8')
  assert.doesNotMatch(text, /engine\.|sessionRef|authorRef|chatRoom|chatHost|body\?\.ref/)
  assert.match(text, /transport\./)
})

test('chat host provisioning stays behind ports', () => {
  const kind = readFileSync(join(root, 'rooms/chat/kind.js'), 'utf8')
  assert.doesNotMatch(kind, /engine\.|createMemberBot|deleteMemberBot/)
})

test('prompt builders do not send messages', () => {
  const text = readFileSync(join(root, 'rooms/studio/runtime/prompts.js'), 'utf8')
  assert.doesNotMatch(text, /sendTurn|engine\./, 'prompts.js both builds prompts and delivers them')
})

test('base HTTP paths stay inside the base adapter', () => {
  for (const file of walk('.')) {
    if (!file.endsWith('.js') || file.endsWith('.test.js')) continue
    const text = readFileSync(join(root, file), 'utf8')
    assert.doesNotMatch(text, /\/api\//, `${file} knows a base HTTP path`)
  }
  const engine = readFileSync(new URL('../engine.js', import.meta.url), 'utf8')
  assert.doesNotMatch(engine, /\/api\//, 'engine.js knows a base HTTP path')
})

test('only the store opens the database', () => {
  // 一个库一个打开者：多开一个就又有了第二份写入路径，事务和往返视图都守不住。
  const openers = walk('.').filter(file => (
    file.endsWith('.js') &&
    !file.endsWith('.test.js') &&
    /from\s+['"](?:node:sqlite|better-sqlite3)['"]/.test(readFileSync(join(root, file), 'utf8'))
  ))
  const allowed = new Set(['store.js', 'data-recovery.js'])
  const extra = openers.filter(file => !allowed.has(file))
  assert.deepEqual(extra, [], `数据库只允许 store.js 和 data-recovery.js 打开：${extra.join('、')}`)
  assert.deepEqual([...allowed].filter(file => !openers.includes(file)), [], '登记的两个打开者必须真的还在打开')
})
