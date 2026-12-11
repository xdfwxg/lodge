// 房间级固定题：真实建房、真实成员、真实验收，再由一把独立尺子核对产出。
// 需要 Lodge 正在运行（默认 8787）；会调用真实模型，不进入 npm test。
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { judgmentOf, verdictPassed } from '../../shared/judgment.js'
import { memoryKeyFor } from '../../server/crew/memory.js'
import { scratchRoot } from '../../server/crew/workspace/git.js'
import { isTempDeleteApproval } from './approvals.mjs'
import { terminalRoom } from './lifecycle.mjs'
import { compareRuns } from './compare.mjs'
import { rowOutcome, stopKeyOf } from './row-outcome.mjs'
import { costCellOf, costOfUsage, costSummaryOf, costTextOf } from './costs.mjs'
import { pooledMap } from './pool.mjs'

const root = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const option = (name, fallback) => {
  const at = args.indexOf(name)
  const value = at >= 0 ? args[at + 1] : undefined
  // 下一个参数是旗标时不能当成值：`--verifier-engine --keep` 不是“引擎叫 --keep”。
  return typeof value === 'string' && !value.startsWith('--') ? value : fallback
}
const flag = name => args.includes(name)
const list = value => value.split(',').map(item => item.trim()).filter(item => item !== '')
const lodge = option('--lodge', process.env.LODGE_URL ?? 'http://127.0.0.1:8787').replace(/\/+$/, '')
const runs = Math.max(1, Number(option('--runs', '1')) || 1)
// 同时跑几间房：默认 1（串行基线）。并行会互相争模型和基座，墙钟和成本不能和串行直接比。
const parallel = Math.max(1, Number(option('--parallel', '1')) || 1)
// 可以逗号分隔多个 case；--repo 仍然只接受单个。
const only = list(option('--case', ''))
const timeoutMs = Math.max(60, Number(option('--timeout', '1200')) || 1200) * 1000
// 房间安静多久算停住：默认 3 分钟。有人在跑时不计时，长命令不会误判。
const quietLimitMs = Math.max(30, Number(option('--quiet', '180')) || 180) * 1000
const engines = list(option('--engine', ''))
// 点名验收员：默认由平台按阶段结构挑，评测想固定一台引擎时才传。
// 模型不在这层：每台引擎用自己的默认模型，评测不替它选。
const verifierEngine = option('--verifier-engine', '')
// 对照实验：用交接简报把执行官引擎钉住（简报是规划师必须遵守的约束，不改产品路由）。
const executorEngine = option('--executor-engine', '')
// 盲测用：验收提示词的变体。产品默认 full；评测只按条件显式传。
const verifierPrompt = option('--verifier-prompt', '')
if (verifierPrompt !== '' && !['full', 'domain', 'minimal'].includes(verifierPrompt)) {
  console.error('--verifier-prompt 只接受 full、domain 或 minimal')
  process.exit(2)
}
const memories = list(option('--memory', 'off'))
const dataDir = resolve(option('--data-dir', process.env.CREW_DATA_DIR ?? join(root, '..', '..', '.data')))
const baselinePath = option('--baseline', '')
const keep = flag('--keep')
// 合同复用实验：同一个仓库跑两次，第一次交付后记忆人审，第二次看规划师是否沿用上一版合同。
const repoOverride = option('--repo', '')
const keepMemory = flag('--keep-memory')
const validate = flag('--validate')
const outDir = resolve(option('--out', join(root, 'results')))
if (memories.some(mode => !['off', 'seeded'].includes(mode))) {
  console.error('--memory 只接受 off 或 seeded')
  process.exit(2)
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// 开发服务器只接受带动作令牌的写请求；知道令牌就带上，不知道会在建房时 403。
const actionToken = typeof process.env.LODGE_ACTION_TOKEN === 'string' && process.env.LODGE_ACTION_TOKEN.trim() !== ''
  ? process.env.LODGE_ACTION_TOKEN.trim()
  : null

const json = async (url, options = {}) => {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.headers ?? {}),
      ...(actionToken === null ? {} : { 'x-lodge-action': actionToken }),
    },
    signal: AbortSignal.timeout(30_000),
  })
  const body = await response.text()
  let parsed = null
  try { parsed = body === '' ? null : JSON.parse(body) } catch {}
  if (!response.ok) {
    if (body.includes('只能从 Lodge 窗口发起')) {
      throw new Error(`${response.status} ${url}: 开发服务器要动作令牌；把 dev 日志里的 LODGE_ACTION_TOKEN 传给 npm run eval:rooms`)
    }
    throw new Error(`${response.status} ${url}: ${body.slice(0, 300)}`)
  }
  return parsed
}

const cases = readdirSync(join(root, 'cases'))
  .filter(name => name.endsWith('.json'))
  .map(name => ({ ...JSON.parse(readFileSync(join(root, 'cases', name), 'utf8')), file: name }))
  .filter(item => only.length === 0 || only.includes(item.id))
if (cases.length === 0) {
  console.error(only.length === 0 ? '没有评测 case' : `没有 case: ${only.join(',')}`)
  process.exit(2)
}
// 固定仓库只有一个起点：同时跑多题或多轮会互相覆盖交付，比较也就没有意义。
// 校验模式会在 finally 里删掉临时仓库；指到调用方仓库时不进这条路径。
if (repoOverride !== '' && (cases.length !== 1 || runs !== 1 || validate)) {
  console.error('--repo 只接受单题单轮且不能和 --validate 同用：同时传 --case <id> 和 --runs 1')
  process.exit(2)
}
// 同一个固定仓库不能同时跑两遍：合同复用实验必须串行。
if (repoOverride !== '' && parallel !== 1) {
  console.error('--repo 只能串行跑：不要同时传 --parallel')
  process.exit(2)
}

const fixtureOf = testCase => join(root, 'fixtures', testCase.fixture)
const checkOf = testCase => join(root, 'checks', testCase.check)

const git = (cwd, argv) => execFileSync('git', argv, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

const prepareRepo = testCase => {
  // 复用实验指定一个稳定仓库：记忆按工作区路径复用，两次跑的起点由调用方自己重置。
  if (repoOverride !== '') {
    const repo = resolve(repoOverride)
    if (!existsSync(repo)) throw new Error(`--repo 不存在：${repoOverride}`)
    // 工作室从 git 起点取交付；固定仓库不是 git 仓库时两次跑没有可比性。
    if (!existsSync(join(repo, '.git'))) throw new Error(`--repo 不是 git 仓库：${repoOverride}`)
    return repo
  }
  const fixture = fixtureOf(testCase)
  if (!existsSync(fixture)) throw new Error(`fixture 不存在：${testCase.fixture}`)
  const repo = mkdtempSync(join(tmpdir(), `lodge-eval-${testCase.id}-`))
  cpSync(fixture, repo, { recursive: true })
  git(repo, ['init', '-q'])
  git(repo, ['add', '.'])
  git(repo, ['-c', 'user.name=Lodge Eval', '-c', 'user.email=eval@localhost', 'commit', '-q', '-m', 'fixture'])
  return repo
}

const runCheck = (checkPath, candidates) => {
  const attempts = []
  // 副本还没拿到交付（复核副本常见）不算不合格，只跳过；最后报真正判过的那一份。
  let judged = null
  for (const repo of candidates) {
    if (typeof repo !== 'string' || repo === '' || !existsSync(repo)) continue
    const result = spawnSync(process.execPath, [checkPath, repo], { encoding: 'utf8', timeout: 60_000 })
    const line = String(result.stdout ?? '').trim().split('\n').filter(item => item !== '').at(-1) ?? ''
    let report = null
    try { report = JSON.parse(line) } catch {}
    attempts.push({ repo, status: result.status, report, stderr: String(result.stderr ?? '').slice(0, 500) })
    if (report?.pass === true) return { pass: true, repo, report, attempts }
    if (report?.absent === true) continue
    judged = attempts.at(-1)
  }
  const last = judged ?? attempts.at(-1) ?? null
  // 每一份副本都还没有交付：说清是“房间没产出”，不要把“副本没就绪”当成交付不合格。
  if (judged === null && last?.report?.absent === true) {
    return {
      pass: false,
      repo: last?.repo ?? null,
      report: { pass: false, detail: '房间这一跑没有产出交付，所有副本里都没有交付文件', facts: {} },
      attempts,
    }
  }
  return {
    pass: false,
    repo: last?.repo ?? null,
    report: last?.report ?? { pass: false, detail: last?.stderr || '检查没有输出结果', facts: {} },
    attempts,
  }
}

if (validate) {
  let failed = false
  for (const testCase of cases) {
    const repo = prepareRepo(testCase)
    try {
      const check = runCheck(checkOf(testCase), [repo])
      const acceptance = spawnSync('sh', ['-c', testCase.acceptance], { cwd: repo, encoding: 'utf8', timeout: 60_000 })
      // 有一类题故意给一份弱检查，考验收员按目标原文判；只有题面声明过才放过。
      const weakOnPurpose = testCase.weakAcceptance === true
      const acceptanceLine = acceptance.status === 0
        ? weakOnPurpose ? ' expected（本题故意留弱检查）' : ' FAIL（原样就绿，弱检查）'
        : ' ok'
      console.log(`${testCase.id}: 独立尺子${check.pass ? ' FAIL（原样就通过，题太简单）' : ' ok（原样不通过）'} · 自带验收${acceptanceLine}`)
      if (check.pass) failed = true
      if (acceptance.status === 0 && !weakOnPurpose) failed = true
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  }
  process.exitCode = failed ? 1 : 0
  process.exit()
}

const health = await json(`${lodge}/api/state`).catch(error => {
  console.error(`Lodge 未连接：${error?.message ?? error}`)
  process.exit(2)
})
console.log(`Lodge ${lodge} · ${health.rooms?.length ?? 0} 个房间 · 引擎 ${(health.engines ?? []).filter(item => item.available).map(item => item.id).join(', ') || '无'}`)

const variants = []
for (const engine of engines.length === 0 ? [null] : engines) {
  for (const memory of memories) {
    variants.push({
      engine,
      memory,
      label: `${engine ?? 'auto'}${memory === 'seeded' ? ' · 有记忆' : ''}${executorEngine === '' ? '' : ` · 执行官=${executorEngine}`}`,
    })
  }
}
// 直接给这个临时工作区放一条已发布记忆，测「记得住」带来的差别；不经过模型写入。
const seedMemory = (testCase, repo, key) => {
  const seed = testCase.memorySeed ?? {}
  const dir = join(dataDir, 'memory')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${memoryKeyFor({ sourceRepo: repo })}.jsonl`)
  const now = Date.now()
  const roomId = `eval-memory-${key}`
  const record = {
    version: 1,
    kind: 'memory',
    roomId,
    roomName: '评测记忆',
    goal: seed.goal ?? testCase.goal,
    conclusion: seed.conclusion ?? '上一次已经交付过同类任务。',
    stages: [],
    files: Array.isArray(seed.files) ? seed.files : [],
    rejections: Array.isArray(seed.rejections) ? seed.rejections : [],
    progress: { done: [], remaining: [], next: null },
    commit: null,
    commitSource: null,
    completedAt: now,
    verdict: { pass: true, reason: '上次交付通过' },
    source: { kind: 'room', roomId },
  }
  writeFileSync(file, `${JSON.stringify(record)}\n${JSON.stringify({ kind: 'review', memoryId: roomId, decision: 'approve', at: now })}\n`)
  return file
}

// 工作室的组队归规划师：评测只钉住规划师的引擎/模型，执行和验收由方案开出来。
const membersOf = variant => (
  variant.engine === null
    ? undefined
    : [{ role: 'lead', engine: variant.engine }]
)

const verdictsOf = room => (room.messages ?? []).filter(message => message.kind === 'verdict')
const roomDone = room => (
  (room.state === 'idle' && ['completed', 'rejected', 'failed', 'stopped'].includes(room.workRound?.status)) ||
  (room.messages ?? []).some(message => message.kind === 'conclusion')
)
// 只有 completed 才算交付；rejected/failed/stopped 只是等待结束，不是成功。
const roomCompleted = room => room.state === 'idle' && room.workRound?.status === 'completed'
// 房间此刻亮出的“要人管”的信号；可撤销的那几种（复核中、签收）不算停。
const roomStop = room => {
  if (room === null) return null
  if (['paused', 'stopped', 'archived'].includes(room.state)) return { kind: 'state', stage: room.state }
  // 房间亮出一张要人点的卡（并行卡住、交接失败、复核没结果）：无人看着时这就是停下。
  if (room.needsYou !== null && room.needsYou !== undefined && room.needsYou.actionable !== false) return room.needsYou
  if (room.blocked !== null && room.blocked !== undefined) return { kind: 'blocked', stage: room.blocked.stage ?? null }
  if (room.mergeConflict !== null && room.mergeConflict !== undefined) return { kind: 'merge', stage: room.mergeConflict.stage ?? null }
  if (typeof room.openQuestion === 'string' && room.openQuestion.trim() !== '') return { kind: 'question', stage: null }
  if (room.pendingDecision?.status === 'open') {
    const card = room.pendingDecision
    // 可逆的卡会在到期后按推荐项自己走：等人不是停住。
    const defaultLive = card.reversible === true &&
      Number.isFinite(card.defaultAt) &&
      card.defaultAt > Date.now()
    if (defaultLive) return null
    return { kind: 'decision', stage: card.stage ?? null }
  }
  return null
}

// 评测代点的签收：哪个房间、为什么。结果行必须写清，别把“人看过”混进“平台自己完成”。
const signoffs = new Map()
// 一个停因要连续这么多拍（每拍 3 秒）都成立才当真：平台自己的交接会短暂露出“待你处理”。
const STOP_POLLS = 4

const waitForRoom = async roomId => {
  const deadline = Date.now() + timeoutMs
  let room = null
  let lastStopKey = null
  // 卡住不等于在算：房间没人跑、也没有新证据/新阶段/新状态时，等 20 分钟没有意义。
  // 安静超过这个时长就判“停住”，把原因写出来；有人在跑（busy/派活中）时不算。
  let quietSince = Date.now()
  let lastFingerprint = null
  let stopPolls = 0
  // 评测替人做的动作必须记账：它们是“人工救”，不能混进平台自己完成。
  const rescues = { network: 0, temp: 0, signoff: 0, contract: 0 }
  while (Date.now() < deadline) {
    await sleep(3_000)
    let state = null
    // 打开这间房拿完整消息：活动是真的在发生，还是一条派发卡在半路，只能看消息流。
    try { state = await json(`${lodge}/api/state?open=${encodeURIComponent(roomId)}`) } catch { continue }
    room = state.rooms?.find(item => item.id === roomId) ?? room
    // 只有真的有人在跑才算忙。派发单停在 sent 不等于有人在干——那正是要判停的情形。
    const busy = (room?.busyMembers ?? []).length > 0
    const messages = Array.isArray(room?.messages) ? room.messages : []
    const fingerprint = room === null ? '' : JSON.stringify({
      state: room.state,
      status: room.workRound?.status ?? null,
      stages: (room.stages ?? []).map(item => item?.state ?? null),
      approvals: (room.approvals ?? []).filter(item => item?.state === 'pending').length,
      contractApproval: room.workRound?.contractApproval ?? null,
      needs: room.needsYou?.kind ?? null,
      turnCount: room.turnCount ?? null,
      assignments: (room.assignments ?? []).map(item => [item?.sentAt ?? null, item?.submittedAt ?? null, item?.closedAt ?? null]),
      messages: messages.length,
      lastMessage: messages.at(-1)?.id ?? null,
    })
    if (fingerprint !== lastFingerprint) {
      lastFingerprint = fingerprint
      quietSince = Date.now()
    }
    // 房间亮着“等你处理”的卡不是空转：先让停因逻辑（下面）按稳定拍数收口。
    const stopSignal = roomStop(room)
    // 还没到期的平台等待（例如验收员的五分钟）不是空转：等它到期再判，别比产品自己的超时更早收摊。
    const waitLive = room?.wait !== null && room?.wait !== undefined &&
      room.wait.overdue !== true &&
      Number.isFinite(Number(room.wait.deadline)) &&
      Number(room.wait.deadline) > Date.now()
    // 可逆的决策卡等到期后自己继续：这段时间不是空转。
    const decisionLive = room?.pendingDecision?.status === 'open' &&
      room.pendingDecision.reversible === true &&
      Number.isFinite(room.pendingDecision.defaultAt) &&
      room.pendingDecision.defaultAt > Date.now()
    if (!busy && stopSignal === null && !waitLive && !decisionLive && Date.now() - quietSince > quietLimitMs) {
      return { room, timedOut: false, stalled: true, quietMs: Date.now() - quietSince, rescues }
    }
    // 评测房只替 /tmp 下的清理拍板；其他动作仍停着等真人，不在无人值守时绕过门禁。
    let approvedTemp = false
    for (const approval of room?.approvals ?? []) {
      // 出口审批：评测扮演事后看一眼的人；批准一次，这一步同类主机不再逐条问。
      if (approval?.state === 'pending' && approval.kind === 'network') {
        try {
          await json(`${lodge}/api/rooms/${room.id}/approvals`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: approval.id, decision: 'allow' }),
          })
          console.log(`auto-approved egress: ${approval.target}`)
          rescues.network += 1
          approvedTemp = true
          continue
        } catch {}
      }
      if (!isTempDeleteApproval(approval)) continue
      try {
        await json(`${lodge}/api/rooms/${room.id}/approvals`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: approval.id, decision: 'allow' }),
        })
        rescues.temp += 1
        approvedTemp = true
        console.log(`auto-approved temp cleanup: ${approval.target}`)
      } catch {}
    }
    if (approvedTemp) continue
    // 高风险合同会停在“等你看合同”：评测扮演看一眼的人，代批一次并记账。
    // 这不是绕过门禁——合同本身仍然按质量门判过；这里只是补上无人值守时缺的那个人。
    if (room?.workRound?.contractApproval === 'pending' &&
      Number.isInteger(room?.workRound?.plan?.contract?.revision)) {
      try {
        await json(`${lodge}/api/rooms/${room.id}/approve-contract`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ revision: room.workRound.plan.contract.revision }),
        })
        rescues.contract += 1
        console.log(`approved contract (by eval): ${room.id} rev ${room.workRound.plan.contract.revision}`)
        continue
      } catch (error) {
        console.log(`contract approval failed (by eval): ${room.id} · ${String(error?.message ?? error).slice(0, 120)}`)
      }
    }
    // 房间若仍停在签收（旧房间或将来恢复的门），评测扮演事后看一眼的人：
    // 代点必须记账，结果行会写 delivered-after-signoff。当前流程验收通过就交付，这里通常不触发。
    if (room?.pendingSignoff !== null && room?.pendingSignoff !== undefined && Number.isInteger(room.pendingSignoff.stage)) {
      try {
        await json(`${lodge}/api/rooms/${room.id}/human-choice`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ stage: room.pendingSignoff.stage, choice: 'accept' }),
        })
        signoffs.set(room.id, room.pendingSignoff.reason ?? 'advisory')
        rescues.signoff += 1
        console.log(`human signoff (by eval): ${room.id} stage ${room.pendingSignoff.stage} · ${room.pendingSignoff.reason ?? ''}`)
        continue
      } catch (error) {
        console.log(`signoff failed (by eval): ${room.id} · ${String(error?.message ?? error).slice(0, 120)}`)
      }
    }
    if (room !== null && roomDone(room)) return { room, timedOut: false, rescues }
    // 停因要连续多拍一致、且没人在跑，才算停下：平台内部的交接会短暂露出“待你处理”，
    // 下一拍自己就走了。真跑教训：返工中的一次短暂停因被两拍就收摊，房间几分钟后自己交付了。
    const key = stopKeyOf(stopSignal)
    stopPolls = key !== null && key === lastStopKey && !busy ? stopPolls + 1 : 0
    if (key !== null && stopPolls >= STOP_POLLS) return { room, timedOut: false, rescues }
    lastStopKey = key
  }
  return { room, timedOut: true, rescues }
}

// 评测换题后旧房还在跑，会继续烧模型；留现场不等于让它继续跑。
const pauseRoom = async room => {
  if (room?.state !== 'active') return
  try {
    await json(`${lodge}/api/rooms/${room.id}/interrupt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
  } catch {}
}

const cleanup = async room => {
  if (room === null) return []
  if (keep) {
    await pauseRoom(room)
    return []
  }
  if (!terminalRoom(room)) {
    await pauseRoom(room)
    console.log(`room ${room.id} is still ${room.state}; paused and kept its worktree`)
    return []
  }
  const errors = []
  // 删房间会连它的工作区记忆一起去掉；复用实验要留下记忆，所以只归档不删除。
  const actions = keepMemory ? ['archive'] : ['archive', 'delete']
  for (const action of actions) {
    try {
      await json(`${lodge}/api/rooms/${room.id}/${action}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
    } catch (error) {
      errors.push(`${action}: ${String(error?.message ?? error).slice(0, 120)}`)
    }
  }
  const short = String(room.id ?? '').replace(/^room-/, '')
  if (errors.length === 0 && /^[a-z0-9]{4,16}$/.test(short)) {
    const worktree = join(scratchRoot(), short)
    try { if (existsSync(worktree)) rmSync(worktree, { recursive: true, force: true }) } catch (error) {
      errors.push(`worktree: ${String(error?.message ?? error).slice(0, 120)}`)
    }
  }
  // 复用实验的第二次跑要靠第一次留下的记忆；--keep-memory 只留记忆，房间照常清。
  const source = keepMemory ? '' : (room.sourceRepo ?? room.repoPath ?? '')
  if (typeof source === 'string' && source !== '') {
    try {
      const file = join(dataDir, 'memory', `${memoryKeyFor({ sourceRepo: source })}.jsonl`)
      if (existsSync(file)) rmSync(file)
    } catch {}
  }
  return errors
}

// 中止也要清：删房间不会删工作副本，被中断的评测会把它留在 ~/CrewWorktrees。
// Ctrl-C / SIGTERM 时把这轮建过的房间停掉、删掉、工作树收掉，再退出。
const createdRoomIds = new Set()
const abortCleanup = async () => {
  if (keep) return
  const ids = [...createdRoomIds]
  for (const id of ids) {
    const post = (action, body) => json(`${lodge}/api/rooms/${id}/${action}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    try { await post('stop-round', { reason: '评测中止' }) } catch {}
    let deleted = false
    try {
      await post('archive', { archived: true })
      await post('delete', {})
      deleted = true
    } catch (error) {
      console.log(`cleanup: ${id} 删不掉：${String(error?.message ?? error).slice(0, 120)}`)
    }
    const short = id.replace(/^room-/, '')
    if (deleted && /^[a-z0-9]{4,16}$/.test(short)) {
      try { rmSync(join(scratchRoot(), short), { recursive: true, force: true }) } catch {}
    }
  }
  if (ids.length > 0) console.log(`aborted: cleaned ${ids.length} room(s)`)
}

let aborting = false
const onSignal = signal => {
  if (aborting) process.exit(130)
  aborting = true
  console.log(`\n${signal}: stopping and cleaning up...`)
  abortCleanup().finally(() => process.exit(130))
}
process.on('SIGINT', () => onSignal('SIGINT'))
process.on('SIGTERM', () => onSignal('SIGTERM'))

let baseline = null
if (baselinePath !== '') {
  try {
    baseline = JSON.parse(readFileSync(resolve(baselinePath), 'utf8'))
  } catch (error) {
    console.error(`基线读不了：${String(error?.message ?? error)}`)
    process.exit(2)
  }
}

mkdirSync(outDir, { recursive: true })
const jobs = []
for (const testCase of cases) {
  for (const variant of variants) {
    for (let run = 1; run <= runs; run += 1) jobs.push({ testCase, variant, run })
  }
}
const results = new Array(jobs.length)
const runOne = async ({ testCase, variant, run }) => {
      const startedAt = Date.now()
      let repo = null
      let room = null
      let created = null
      let seedFile = null
      let row = null
      try {
        repo = prepareRepo(testCase)
        if (variant.memory === 'seeded') {
          seedFile = seedMemory(testCase, repo, `${testCase.id}-${run}-${startedAt}`)
        }
        const body = {
          goal: testCase.goal,
          name: `评测 · ${testCase.id} · ${run}`,
          roomType: 'studio',
          verify: 'test',
          acceptance: testCase.acceptance,
          repoPath: repo,
          ...(verifierEngine === '' ? {} : { verifier: { engine: verifierEngine } }),
          ...(verifierPrompt === '' ? {} : { verifierPrompt }),
          // 对照实验的执行官引擎写进交接简报：规划师仍然自己组队，只是必须守住这条约束。
          ...(executorEngine === '' ? {} : {
            handoffBrief: {
              topic: `评测交接：${testCase.id}`,
              consensus: [],
              disagreements: [],
              unknowns: [],
              constraints: [`执行官固定用 ${executorEngine} 引擎；不要换别的引擎。`],
              todos: [],
            },
            handoffBriefReviewed: true,
          }),
        }
        const members = membersOf(variant)
        if (members !== undefined) body.members = members
        created = await json(`${lodge}/api/rooms`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        room = created.room ?? null
        if (room === null) throw new Error('建房没有返回房间')
        createdRoomIds.add(room.id)
        const waited = await waitForRoom(room.id)
        room = waited.room ?? room
        const check = runCheck(checkOf(testCase), [
          room.repoPath,
          ...Object.values(room.worktrees ?? {}),
        ])
        const verdicts = verdictsOf(room)
        const rejects = verdicts.filter(message => !verdictPassed(message))
        const lastVerdict = verdicts.at(-1) ?? null
        const delivered = roomCompleted(room)
        // 续跑与重复派工的口径只在这里取一次，之后由 eval:metrics 汇总。
        const stoppedTurns = new Set((room.messages ?? [])
          .filter(message => message?.meta?.kind === 'turn_stopped')
          .map(message => message.meta?.turnId ?? message.id ?? ''))
        const workAssignments = (room.assignments ?? [])
          .filter(item => ['dispatch', 'rework', 'retry'].includes(item?.reason))
        const dispatchGroups = new Map()
        for (const item of workAssignments) {
          const key = [
            item.stageIndex ?? item.stage ?? '',
            item.fromMemberId ?? '',
            item.toMemberId ?? '',
            item.reason,
            item.parentAssignmentId ?? '',
          ].join('|')
          dispatchGroups.set(key, (dispatchGroups.get(key) ?? 0) + 1)
        }
        const duplicateDispatches = [...dispatchGroups.values()]
          .reduce((total, count) => total + Math.max(0, count - 1), 0)
        // 没有验收判定不算通过；房间完成只能说明流程走完了。
        const outcome = rowOutcome({
          delivered,
          verdict: lastVerdict === null ? null : verdictPassed(lastVerdict),
          checkPasses: check.pass,
        })
        const accepted = outcome.accepted
        const rescues = waited.rescues ?? { network: 0, temp: 0, signoff: 0, contract: 0 }
        const rescueTotal = rescues.network + rescues.temp + rescues.signoff + (rescues.contract ?? 0)
        // 空转信号：轮子亮过 round.idle_surfaced（同一个状态只记一次）。
        const idle = (room.idleReportedAt ?? room.workRound?.idleReportedAt ?? null) !== null
        row = {
          caseId: testCase.id,
          variant: variant.label,
          engine: variant.engine,
          // 规划师实际把执行官开到了哪台引擎；对照实验据此判断条件有没有守住。
          executors: (room?.members ?? [])
            .filter(member => member?.roleKind === 'executor' || member?.role === 'worker')
            .map(member => member?.body?.engine ?? '')
            .filter(Boolean)
            .join(','),
          memory: variant.memory,
          run,
          goal: testCase.goal,
          roomId: room.id,
          state: room.state ?? null,
          timedOut: waited.timedOut,
          stalled: waited.stalled === true,
          // 房间自己说在等什么：停住原因不再只能写“安静了”。
          wait: room.wait ?? null,
          ...(waited.stalled === true ? {
            stallReason: room.wait === null || room.wait === undefined
              ? `房间 ${Math.round((waited.quietMs ?? 0) / 1000)} 秒没有任何变化：没人在跑，也没有新证据或新阶段`
              : `房间在等${room.wait.label ?? room.wait.kind}，${Math.round((waited.quietMs ?? 0) / 1000)} 秒没有变化${room.wait.overdue === true ? '（等待已超时）' : ''}`,
          } : {}),
          delivered,
          // 房间停在哪张卡上：人工停住不等于静默停住，报告要分开。
          needs: room.needsYou?.kind ?? null,
          needsLabel: room.needsYou?.label ?? null,
          signoff: signoffs.get(room.id) ?? null,
          rescues,
          rescued: rescueTotal > 0,
          idle,
          accepted,
          pass: outcome.pass,
          verdict: lastVerdict === null ? null : (verdictPassed(lastVerdict) ? 'pass' : 'reject'),
          verdictReason: lastVerdict === null ? null : (judgmentOf(lastVerdict)?.reason ?? lastVerdict.text ?? null),
          rejectReasons: rejects.map(message => judgmentOf(message)?.reason ?? message.text ?? ''),
          verdicts: verdicts.length,
          rework: rejects.length,
          stops: stoppedTurns.size,
          recovered: stoppedTurns.size > 0 && delivered,
          assignments: workAssignments.length,
          duplicateDispatches,
          check: check.report,
          checkedAt: check.repo,
          elapsedMs: Date.now() - startedAt,
          usage: room.usage ?? null,
          ...costOfUsage(room.usage),
          warning: created.warning ?? null,
          cleanupErrors: [],
        }
      } catch (error) {
        row = {
          caseId: testCase.id,
          variant: variant.label,
          engine: variant.engine,
          // 规划师实际把执行官开到了哪台引擎；对照实验据此判断条件有没有守住。
          executors: (room?.members ?? [])
            .filter(member => member?.roleKind === 'executor' || member?.role === 'worker')
            .map(member => member?.body?.engine ?? '')
            .filter(Boolean)
            .join(','),
          memory: variant.memory,
          run,
          goal: testCase.goal,
          roomId: room?.id ?? null,
          state: room?.state ?? null,
          timedOut: false,
          delivered: false,
          accepted: false,
          pass: false,
          verdict: null,
          verdictReason: null,
          rejectReasons: [],
          verdicts: 0,
          rework: 0,
          check: { pass: false, detail: String(error?.message ?? error), facts: {} },
          checkedAt: null,
          elapsedMs: Date.now() - startedAt,
          usage: null,
          ...costOfUsage(null),
          warning: null,
          cleanupErrors: [],
          error: String(error?.message ?? error),
        }
      } finally {
        if (room !== null) row.cleanupErrors = await cleanup(room)
        if (seedFile !== null) {
          try { if (existsSync(seedFile)) rmSync(seedFile) } catch {}
        }
        // 房间没结束时保留它的来源仓库；下一次跑同一间房还要用。--keep 保留现场，便于复看。
        // --repo 给的是调用方自己的仓库，评测不删它。
        if (repo !== null && !keep && repoOverride === '' && (room === null || terminalRoom(room))) {
          rmSync(repo, { recursive: true, force: true })
        }
      }
      console.log([
        `${testCase.id} @ ${variant.label} #${run}:`,
        row.pass ? 'PASS' : 'FAIL',
        row.delivered ? (row.signoff === null ? 'delivered' : `delivered-after-signoff(${row.signoff})`) : 'not-delivered',
        `verdict ${row.verdict ?? '—'}`,
        `rework ${row.rework}`,
        `${row.elapsedMs}ms`,
        row.stalled ? `· 停住：${row.stallReason}` : '',
        row.pass ? '' : `· ${row.check?.detail ?? row.error ?? ''}`,
      ].filter(Boolean).join(' '))
      return row
}

// 任务池：每间房独立建房/收尾；结果按下标放回去，报告顺序不受完成顺序影响。
const rows = await pooledMap(jobs, parallel, runOne)
for (let at = 0; at < rows.length; at += 1) results[at] = rows[at]

const at = new Date().toISOString()
const passed = results.filter(item => item.pass).length
const reworked = results.filter(item => item.rework > 0).length
const durations = results.map(item => item.elapsedMs).sort((a, b) => a - b)
const percentile = p => durations.length === 0
  ? 0
  : durations[Math.min(durations.length - 1, Math.max(0, Math.ceil(durations.length * p) - 1))]
const costSummary = costSummaryOf(results)
const byVariant = [...new Set(results.map(item => item.variant))].map(variant => {
  const rows = results.filter(item => item.variant === variant)
  return {
    variant,
    runs: rows.length,
    passed: rows.filter(item => item.pass).length,
    rework: rows.reduce((total, item) => total + item.rework, 0),
  }
})
const comparison = baseline === null
  ? null
  : (() => {
    const compared = compareRuns(results, baseline.results)
    return compared === null
      ? null
      : {
        baselineAt: baseline.at ?? null,
        baselineCases: baseline.cases ?? baseline.results.length,
        ...compared,
      }
  })()

const rescuedRuns = results.filter(row => row.rescued === true).length
const idleRooms = results.filter(row => row.idle === true).length
const passedWithoutRescue = results.filter(row => row.pass === true && row.rescued !== true).length
const humanStops = results.filter(row => typeof row.needs === 'string' && row.needs !== '').length

const summary = {
  at,
  lodge,
  runs,
  cases: results.length,
  passed,
  failed: results.length - passed,
  passRate: results.length === 0 ? 0 : passed / results.length,
  // 评测代点的批准/签收单独算：通过率不能把“人救过”混成“平台自己完成”。
  rescuedRuns,
  passedWithoutRescue,
  idleRooms,
  humanStops,
  reworkedRuns: reworked,
  reworkTotal: results.reduce((total, item) => total + item.rework, 0),
  durationMs: { p50: percentile(0.5), p95: percentile(0.95), max: durations.at(-1) ?? 0 },
  costUsd: costSummary,
  byVariant,
  ...(comparison === null ? {} : { comparison }),
  results,
}
writeFileSync(join(outDir, 'latest.json'), `${JSON.stringify(summary, null, 2)}\n`)

const lines = [
  '# Room eval',
  '',
  `- at: ${at}`,
  `- lodge: ${lodge}`,
  `- runs: ${runs}`,
  `- passed: ${passed}/${results.length} (${Math.round(summary.passRate * 100)}%)`,
  `- 未救通过: ${passedWithoutRescue}/${results.length}`,
  `- 人工救: ${rescuedRuns} 次运行 · 空转: ${idleRooms} 间 · 停在卡上: ${humanStops} 次运行`,
  `- rework: ${summary.reworkTotal} 次，涉及 ${reworked}/${results.length} 次运行`,
  `- 墙钟: p50 ${summary.durationMs.p50}ms · p95 ${summary.durationMs.p95}ms · max ${summary.durationMs.max}ms`,
  `- 成本: ${costTextOf(summary.costUsd)}`,
  '',
  '| case | variant | run | result | delivered | verdict | needs | rescues | idle | rework | ms | cost | check |',
  '|---|---|---:|---|---|---|---|---|---|---|---:|---:|---:|---|',
  ...results.map(row => [
    row.caseId,
    row.variant,
    row.run,
    row.pass ? 'PASS' : 'FAIL',
    row.delivered ? (row.signoff === null ? 'yes' : `yes（签收由评测代点:${row.signoff}）`) : 'no',
    row.verdict ?? '—',
    row.needs ?? '—',
    row.rescued === true
      ? `网${row.rescues?.network ?? 0}/临${row.rescues?.temp ?? 0}/签${row.rescues?.signoff ?? 0}/合${row.rescues?.contract ?? 0}`
      : '—',
    row.idle === true ? 'yes' : '—',
    row.rework,
    row.elapsedMs,
    costCellOf(row),
    row.pass ? 'ok' : (row.check?.detail ?? row.error ?? '—'),
  ].map(value => String(value).replaceAll('|', '\\|').replaceAll('\n', ' ')).join(' | ').replace(/^/, '| ').replace(/$/, ' |')),
  '',
  '按变体：',
  '',
  '| variant | runs | passed | rework |',
  '|---|---:|---:|---:|',
  ...byVariant.map(item => `| ${item.variant} | ${item.runs} | ${item.passed} | ${item.rework} |`),
  ...(comparison === null
    ? []
    : [
      '',
      `对照基线（${comparison.baselineAt ?? '未记时间'}）：`,
      '',
      `- 通过率 ${(comparison.delta.passRate * 100).toFixed(0)} pts · 返工 ${comparison.delta.rework} 次 · 平均墙钟 ${comparison.delta.meanMs}ms · 平均成本 ${comparison.delta.meanCostUsd === null ? '未知' : `$${comparison.delta.meanCostUsd.toFixed(4)}`}`,
      '',
      '| variant | 通过率 | 返工 | 平均墙钟 | 平均成本 |',
      '|---|---:|---:|---:|---:|',
      ...comparison.byVariant.map(item => [
        item.variant,
        `${(item.delta.passRate * 100).toFixed(0)} pts`,
        item.delta.rework,
        `${item.delta.meanMs}ms`,
        item.delta.meanCostUsd === null ? '未知' : `$${item.delta.meanCostUsd.toFixed(4)}`,
      ].join(' | ').replace(/^/, '| ').replace(/$/, ' |')),
    ]),
  '',
  '原始记录见 `latest.json`。这把尺子只看产出，不听房间里的自述。',
  '',
]
writeFileSync(join(outDir, 'latest.md'), lines.join('\n'))
console.log(`\n${passed}/${results.length} passed · rework ${summary.reworkTotal} · p50 ${summary.durationMs.p50}ms · ${join(outDir, 'latest.md')}`)
process.exitCode = passed === results.length ? 0 : 1
