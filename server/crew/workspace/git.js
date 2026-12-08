import * as log from '../log.js'
import { isExecutor } from '../room-members.js'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { roomDir, roomRootOf, worktreeRoot } from '../paths.js'
import { syncLocalEnvironment } from './fs.js'
import { chooseFreePort } from './ports.js'
import { workerIds } from '../room-members.js'
import { isWithin } from './paths.js'

// 房间本地的运行文件不是交付内容：不进候选 commit、不进验收 diff。
export const LOCAL_ONLY = ['.crew', '.lodge', '.env', '.env.local', '.env.*', 'node_modules']
export const diffScope = ['.', ...LOCAL_ONLY.map(path => `:(exclude)${path}`)]

// 执行者可能自己 git add -A；worktree 级别的 excludes 让本地运行文件不会被误提交。
const LOCAL_EXCLUDES = ['.crew/', '.lodge/', '.env', '.env.*', '!.env.example', '!.env.sample', '!.env.template', 'node_modules/']
const EXAMPLE_ENV = new Set(['.env.example', '.env.sample', '.env.template'])
const isSecretName = name => name === '.env' || (name.startsWith('.env.') && !EXAMPLE_ENV.has(name))

// 仓库把 .env 跟踪进来时，验收 worktree 仍不应拿到它；删掉的是复核副本，不是源仓库。
const stripTrackedSecrets = path => {
  try {
    const listing = git(path, ['ls-files', '-z']).split('\0').filter(Boolean)
    for (const file of listing) {
      if (!isSecretName(basename(file))) continue
      try { rmSync(join(path, file), { force: true }) } catch {}
    }
  } catch {}
}

const ensureLocalExcludes = (path, base) => {
  try {
    const file = join(base, '.lodge-exclude')
    const content = `${LOCAL_EXCLUDES.join('\n')}\n`
    if (!existsSync(file) || readFileSync(file, 'utf8') !== content) writeFileSync(file, content)
    // 排除文件在房间目录里，不在成员工作区里：两个都要声明。
    git(path, ['config', '--worktree', 'core.excludesFile', file], { roots: [base] })
  } catch (error) {
    // 失败不拦建房，但不能静默：没有这份排除，执行官的 `git add -A` 会把本地运行文件带进交付。
    log.warn(`[lodge] 本地排除没挂上（${path}）：${error?.message ?? error}`)
  }
}
const enableWorktreeConfig = source => {
  try {
    git(source, ['config', 'extensions.worktreeConfig', 'true'])
  } catch {}
}

// git provider：当前唯一实现。业务只通过 workspace.js 的端口调用这些动作。
export const id = 'git'

const MAX_OUTPUT = 64 * 1024
const clip = text => (text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n…（输出已截断）` : text)

// 机器上没有全局 git 身份时，commit/merge 会直接失败；房间自己的记录统一用固定身份。
const GIT_IDENTITY = ['-c', 'user.name=Lodge', '-c', 'user.email=lodge@localhost']
// 默认 core.quotepath=true 会把中文文件名输出成 "\346..."；交付清单要的是原样路径。
const GIT_RAW_PATH = ['-c', 'core.quotepath=false']

// 没有工作区路径时宁可直接失败，也不能把进程目录当成房间仓库。
const requirePath = cwd => {
  if (typeof cwd !== 'string' || cwd === '') throw new Error('缺少工作区路径')
  return cwd
}

// 所有 git 调用只走这一条：由基座在边界里执行。
// 生产组合根注入基座客户端；测试进程由 scripts/test-runner.mjs 注入本地 exec。
// 没有配置端口就拒绝，不退回到本地 exec——那样边界就漏了。
let gitRunner = null
export const setGitRunner = fn => {
  gitRunner = typeof fn === 'function' ? fn : null
}

// 一次调用里产品要碰的目录：工作目录本身，加上显式给出的根（比如克隆的源仓库）。
// 用户选的源仓库可以在任何地方，产品是声明它的人；基座只执行这份声明。
const executeGit = (cwd, args, { roots = [], timeoutMs = 120_000 } = {}) => {
  if (typeof gitRunner !== 'function') throw new Error('没有配置受控 git 端口')
  const work = requirePath(cwd)
  const declared = [...new Set([work, ...roots.filter(root => typeof root === 'string' && root !== '')])]
  const result = gitRunner({ work, args, roots: declared, timeoutMs })
  if (result === null || typeof result !== 'object') throw new Error('受控 git 端口没有返回结果')
  if (result.timedOut === true) throw new Error('受控 git 超时了；先看工作副本是不是卡住了')
  if (result.code !== 0) {
    const message = String(result.stderr ?? '').trim() || `git 退出 ${result.code}`
    const error = new Error(message)
    error.code = result.code
    error.stdout = String(result.stdout ?? '')
    error.stderr = String(result.stderr ?? '')
    throw error
  }
  return String(result.stdout ?? '')
}

const git = (cwd, args, options) => executeGit(cwd, [...GIT_RAW_PATH, ...args], options)

// 读 git 可能失败：失败要能认出来。以前失败返回空字符串，调用方把“读不到”当成“干净/
// 没改动”，于是合并冲突会在读不到工作区时被当成已经解决。现在带一个 ok 标记。
const gitAsync = async (args, cwd) => {
  try {
    return { ok: true, stdout: executeGit(cwd, [...GIT_RAW_PATH, ...args], { timeoutMs: 20_000 }) }
  } catch (error) {
    return { ok: false, stdout: typeof error?.stdout === 'string' ? error.stdout : '' }
  }
}

export const capabilities = () => ({
  vcs: 'git',
  isolation: 'worktree',
  diff: 'patch',
  candidate: true,
  merge: true,
  // 提交由基座在边界里执行，能力始终在。
  commit: true,
})

export const scratchRoot = () => worktreeRoot()

// 工作副本对账：记录每棵树当前的 HEAD 和未提交状态，越界时可以按底线退回。
export const snapshotWorktrees = room => {
  const entries = new Map()
  for (const [memberId, path] of Object.entries(room?.worktrees ?? {})) {
    if (typeof path !== 'string' || path === '' || !existsSync(path)) continue
    try {
      entries.set(memberId, {
        memberId,
        path,
        head: git(path, ['rev-parse', 'HEAD']).trim(),
        status: git(path, ['status', '--porcelain']).trim(),
      })
    } catch {}
  }
  return entries
}

// 工作树里哪些文件带着改动、内容指纹是什么：写边界按“这一回合谁动过哪几个文件”回退。
// 用内容指纹而不是只看文件名：受害者自己未提交的改动要原样留着，只退回别人动过的那几处。
export const changedFilesOf = path => {
  const out = new Map()
  let text = ''
  try {
    // 不要 trim 整段：第一行的状态列可能是 " M"，去掉前导空格会把路径切错一位。
    text = git(path, ['-c', 'core.quotePath=false', 'status', '--porcelain'])
  } catch {
    return out
  }
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    const raw = line.slice(3).trim()
    if (raw === '') continue
    const target = raw.includes(' -> ') ? raw.split(' -> ').pop() : raw
    const file = target.replace(/^"(.*)"$/, '$1')
    try {
      out.set(file, createHash('sha1').update(readFileSync(join(path, file))).digest('hex'))
    } catch {
      out.set(file, 'missing')
    }
    if (out.size >= 200) break
  }
  return out
}

// 基线里这些文件的内容：回退时把受害者自己未提交的版本原样写回去。
// 单文件过大或读不了就不收内容，回退那一条会如实失败、交给人。
export const readChangedContents = (path, files, { limit = 256 * 1024 } = {}) => {
  const out = new Map()
  for (const file of files) {
    try {
      const abs = join(path, file)
      if (statSync(abs).size > limit) continue
      out.set(file, readFileSync(abs))
    } catch {}
  }
  return out
}

export const restoreWorktree = (path, head) => {
  git(path, ['reset', '--hard', head])
  git(path, ['clean', '-fd'])
}

// 只退回指定的路径：已跟踪的重置到 HEAD，未跟踪的删掉；工作包之内的改动原样保留。
export const revertPaths = ({ path, files }) => {
  const reverted = []
  const failed = []
  for (const file of Array.isArray(files) ? files : []) {
    if (typeof file !== 'string' || file === '') {
      failed.push(file)
      continue
    }
    const target = isAbsolute(file) ? file : join(path, file)
    if (!isWithin(path, target)) {
      failed.push(file)
      continue
    }
    let tracked = false
    try {
      git(path, ['ls-files', '--error-unmatch', '--', file])
      tracked = true
    } catch {}
    if (tracked) {
      try {
        git(path, ['checkout', 'HEAD', '--', file])
        reverted.push(file)
      } catch {
        failed.push(file)
      }
      continue
    }
    try {
      rmSync(target, { force: true })
      reverted.push(file)
    } catch {
      failed.push(file)
    }
  }
  return { reverted, failed }
}

export const probeSource = ({ source }) => {
  if (typeof source !== 'string' || source === '') return { ok: false, error: '缺少工作文件夹' }
  try {
    executeGit(source, ['rev-parse', '--is-inside-work-tree'], { timeoutMs: 20_000 })
    return { ok: true }
  } catch {
    return { ok: false, error: '工作文件夹不是 git 仓库；先 git init，或留空让规划师在临时仓库里判断' }
  }
}

// 房间仓库：不存在就建一个带初始提交的 git 仓库，保证验收 diff 有 HEAD。
const ensureRepo = path => {
  mkdirSync(path, { recursive: true })
  try {
    executeGit(path, ['rev-parse', '--is-inside-work-tree'], { timeoutMs: 20_000 })
    return path
  } catch {}
  git(path, ['init', '-q'])
  const readme = join(path, 'README.md')
  if (!existsSync(readme)) writeFileSync(readme, `# ${basename(path)}\n`)
  git(path, ['add', 'README.md'])
  git(path, [...GIT_IDENTITY, 'commit', '-q', '-m', 'room: initial'])
  return path
}

const diskMinMb = () => Number(process.env.CREW_DISK_MIN_FREE_MB ?? 512)

const ensureDiskSpace = path => {
  const min = diskMinMb()
  if (!Number.isFinite(min) || min <= 0) return
  try {
    mkdirSync(path, { recursive: true })
  } catch {
    return
  }
  let free
  try {
    const stat = statfsSync(path)
    free = stat.bavail * stat.bsize
  } catch {
    return
  }
  if (free < min * 1024 * 1024) {
    throw new Error(`磁盘可用空间不足：至少需要 ${min}MB，当前 ${Math.round(free / 1024 / 1024)}MB`)
  }
}

const portBase = () => {
  const value = Number(process.env.CREW_WORKTREE_PORT_BASE ?? 4100)
  return Number.isFinite(value) ? value : 4100
}

const portOffset = short => {
  let hash = 0
  for (const char of short) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return (hash % 40) * 10
}

// 每个成员一个工作区：worker 一个分支 worktree，verifier 一个 detached worktree，其余只读克隆。
export const prepareRoom = ({ source, short, members }) => {
  const base = join(scratchRoot(), short)
  try {
    ensureRepo(source)
    ensureDiskSpace(scratchRoot())
    mkdirSync(base, { recursive: true })
    enableWorktreeConfig(source)
    const byMember = {}
    const branches = {}
    const ports = {}
    const environment = {}
    let nextPort = portBase() + portOffset(short)
    const takePort = () => {
      const chosen = chooseFreePort(nextPort)
      nextPort = chosen.next
      return chosen.port
    }
    for (const member of members) {
      const path = join(base, member.id)
      if (isExecutor(member)) {
        const branch = `crew/${short}/${member.id}`
        // 目标目录在源仓库外：基座要求参数里的绝对路径都落在声明的根里。
        git(source, ['worktree', 'add', '-b', branch, path, 'HEAD'], { roots: [base] })
        ensureLocalExcludes(path, base)
        branches[member.id] = branch
        byMember[member.id] = { path, kind: 'worktree', branch }
        environment[member.id] = syncLocalEnvironment(source, path)
        ports[member.id] = takePort()
        continue
      }
      if (member.role === 'verifier') {
        git(source, ['worktree', 'add', '--detach', path, 'HEAD'], { roots: [base] })
        ensureLocalExcludes(path, base)
        stripTrackedSecrets(path)
        byMember[member.id] = { path, kind: 'verify' }
        environment[member.id] = syncLocalEnvironment(source, path, { copyEnv: false })
        ports[member.id] = takePort()
        continue
      }
      git(base, ['clone', '--quiet', '--no-hardlinks', source, path], { roots: [source] })
      stripTrackedSecrets(path)
      byMember[member.id] = { path, kind: 'clone' }
    }
    const workers = members.filter(isExecutor)
    // 多执行官时，房间的交付目录是集成 worktree；各执行分支合并到这里，源仓库主分支不动。
    let integration = null
    if (workers.length > 1) {
      const path = join(base, 'integration')
      const branch = `crew/${short}/integration`
      git(source, ['worktree', 'add', '-b', branch, path, 'HEAD'], { roots: [base] })
      ensureLocalExcludes(path, base)
      integration = { path, branch, kind: 'worktree' }
      environment.integration = syncLocalEnvironment(source, path)
      ports.integration = takePort()
    }
    return {
      root: base,
      sourceRepo: source,
      members: byMember,
      branches,
      integration,
      ports,
      environment,
      primaryBranch: integration?.branch ?? branches[workers[0]?.id] ?? '',
      roomPath: integration?.path ?? byMember[workers[0]?.id]?.path,
    }
  } catch (error) {
    try { rmSync(base, { recursive: true, force: true }) } catch {}
    try { git(source, ['worktree', 'prune']) } catch {}
    throw error
  }
}

const roomShort = room => String(room?.id ?? '').replace(/^room-/, '') || 'room'
const nextMemberPort = room => {
  const used = Object.values(room?.ports ?? {}).filter(value => Number.isFinite(value))
  const start = used.length === 0 ? portBase() + portOffset(roomShort(room)) : Math.max(...used) + 10
  return chooseFreePort(start).port
}

// 建后加成员：沿用 prepareRoom 的隔离规则，只创建新增成员的工作区。
export const addMember = ({ room, member }) => {
  const source = room?.sourceRepo
  if (typeof source !== 'string' || source === '') throw new Error('房间没有源仓库，不能新增成员')
  const short = roomShort(room)
  const base = join(scratchRoot(), short)
  const path = join(base, member.id)
  if (existsSync(path)) throw new Error(`成员的工作文件夹已经有了：${member.id}`)
  mkdirSync(base, { recursive: true })
  enableWorktreeConfig(source)
  let branch = null
  if (isExecutor(member)) {
    branch = `crew/${short}/${member.id}`
    // 同一成员被移除后再加回来时，旧分支还在；先清掉，否则 worktree add -b 会失败。
    try {
      git(source, ['rev-parse', '--verify', `refs/heads/${branch}`])
      git(source, ['branch', '-D', branch])
    } catch {}
    git(source, ['worktree', 'add', '-b', branch, path, 'HEAD'], { roots: [base] })
    ensureLocalExcludes(path, base)
  } else if (member.role === 'verifier') {
    git(source, ['worktree', 'add', '--detach', path, 'HEAD'], { roots: [base] })
    ensureLocalExcludes(path, base)
    stripTrackedSecrets(path)
  } else {
    git(base, ['clone', '--quiet', '--no-hardlinks', source, path], { roots: [source] })
    stripTrackedSecrets(path)
  }
  return {
    path,
    branch,
    kind: isExecutor(member) ? 'worktree' : member.role === 'verifier' ? 'verify' : 'clone',
    port: nextMemberPort(room),
    environment: syncLocalEnvironment(source, path, { copyEnv: member.role !== 'verifier' }),
  }
}

const memberPathOf = (room, member) => room?.worktrees?.[member?.id ?? member]

export const removeMember = ({ room, member }) => {
  const path = memberPathOf(room, member)
  if (typeof path !== 'string' || path === '') return false
  if (!isWithin(scratchRoot(), path)) return false
  try {
    git(room.sourceRepo, ['worktree', 'remove', '--force', path], { roots: [dirname(path)] })
  } catch {
    rmSync(path, { recursive: true, force: true })
    // 目录是手删的，git 的元数据还记着它；不清掉会在下次 add 时撞见旧 worktree。
    try { git(room.sourceRepo, ['worktree', 'prune']) } catch {}
  }
  const branch = room?.branches?.[member?.id ?? member]
  if (typeof branch === 'string' && branch.startsWith(`crew/${roomShort(room)}/`)) {
    try { git(room.sourceRepo, ['branch', '-D', branch]) } catch {}
  }
  return true
}

export const head = ({ path }) => git(path, ['rev-parse', 'HEAD']).trim()

// 回退备份分支带时间戳；只清自己创建的 rewind/*，看不懂的一律保留。
export const pruneRewindBranches = ({ path, ttlMs = 7 * 24 * 60 * 60 * 1000, now = Date.now() } = {}) => {
  if (typeof path !== 'string' || path === '' || !existsSync(path)) return 0
  let listing = ''
  try {
    listing = git(path, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/rewind/'])
  } catch {
    return 0
  }
  let removed = 0
  for (const name of listing.split('\n').map(line => line.trim()).filter(Boolean)) {
    if (!name.startsWith('rewind/')) continue
    const stamp = Number(name.split('/').at(-1))
    if (!Number.isFinite(stamp) || stamp <= 0) continue
    if (now - stamp < ttlMs) continue
    try {
      git(path, ['branch', '-D', name])
      removed += 1
    } catch {}
  }
  return removed
}

// 回到某个阶段起点：先给当前 HEAD 和执行官留备份分支，再重置；
// 有未提交的已跟踪改动就拒绝，避免把人的工作当临时结果丢掉。
export const restore = ({ room, base }) => {
  const repoPath = room?.repoPath
  if (typeof repoPath !== 'string' || repoPath === '') throw new Error('房间没有工作文件夹')
  if (!isWithin(scratchRoot(), repoPath)) throw new Error('房间工作文件夹不在工作区内，不能回退')
  const workers = workerIds(room)
  const memberPaths = Object.entries(room?.worktrees ?? {})
    .filter(([member, path]) => workers.includes(member) && typeof path === 'string' && existsSync(path) && isWithin(scratchRoot(), path))
  const targets = [{ name: 'room', path: repoPath }, ...memberPaths.map(([member, path]) => ({ name: member, path }))]
    .filter((item, index, list) => list.findIndex(other => other.path === item.path) === index)
  const dirty = targets.find(item => git(item.path, ['status', '--porcelain', '--untracked-files=no']).trim() !== '')
  if (dirty !== undefined) throw new Error(`还有没保存的改动：${dirty.path}；先等系统合并或清理，再回到这一步`)
  if (git(repoPath, ['cat-file', '-t', base]).trim() !== 'commit') {
    throw new Error('这一步的起点没有版本记录，不能回到这里')
  }
  const stamp = Date.now()
  const short = roomShort(room)
  const backups = targets.map(item => {
    const name = `rewind/${short}/${item.name}/${stamp}`
    git(repoPath, ['branch', name, git(item.path, ['rev-parse', 'HEAD']).trim()])
    return name
  })
  for (const item of targets) git(item.path, ['reset', '--hard', base])
  return { base, backups }
}

// 交付自带的证明在一次性 detached worktree 里跑；测试产生的文件不写回交付 worktree。
export const isolatedCopy = ({ source, ref }) => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-proof-'))
  const path = join(root, 'repo')
  try {
    git(source, ['worktree', 'add', '--detach', path, ref || 'HEAD'], { roots: [root] })
    stripTrackedSecrets(path)
    return { root, path, ref: ref || 'HEAD', environment: syncLocalEnvironment(source, path, { copyEnv: false }) }
  } catch (error) {
    rmSync(root, { recursive: true, force: true })
    throw error
  }
}

export const removeIsolatedCopy = ({ source, copy }) => {
  try {
    git(source, ['worktree', 'remove', '--force', copy.path], { roots: [copy.root] })
  } catch {}
  try {
    rmSync(copy.root, { recursive: true, force: true })
  } catch {}
}

// 冲突现场的三份内容：基准、房间当前、成员分支。只读给人看，不替人选边。
const conflictVersions = ({ path, files }) => files.map(file => {
  const stage = number => {
    try {
      return git(path, ['show', `:${number}:${file}`]).slice(0, 20_000)
    } catch {
      return ''
    }
  }
  return { path: file, base: stage(1), ours: stage(2), theirs: stage(3) }
})

// 把执行分支合进房间集成分支；冲突时回滚合并并把冲突文件交给人，不自动选边。
export const integrate = ({ path, branch, keepConflict = false }) => {
  try {
    git(path, [...GIT_IDENTITY, 'merge', '--no-edit', '--no-ff', branch])
    return { ok: true }
  } catch (error) {
    let files = []
    try {
      files = git(path, ['diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean)
    } catch {}
    const versions = conflictVersions({ path, files })
    // 留给人处理时保留合并现场：冲突文件、MERGE_HEAD 都在，解决并提交后才能继续。
    if (!keepConflict) {
      try {
        git(path, ['merge', '--abort'])
      } catch {}
    }
    return { ok: false, files, versions, error: String(error?.stderr ?? error?.message ?? error).trim() }
  }
}

// 复核前把 verifier 目录重置到 executor 的最新候选提交；之前复核写下的东西全部丢掉，本地环境再同步。
// 并行成员在自己的 worktree 里工作；每次派发（含重做）先对齐到这一阶段的起点。
export const resetMemberWorktree = ({ path, ref, source }) => {
  if (typeof path !== 'string' || path === '' || typeof ref !== 'string' || ref === '') return false
  // reset/clean 写的是源仓库 .git/worktrees 下的 index，和候选提交同一份边界。
  const roots = typeof source === 'string' && source !== '' ? [source] : []
  git(path, ['reset', '--hard', '-q', ref], { roots })
  // 不带 -x，并显式保留房间运行记录与本地环境；它们不是交付内容。
  git(path, ['clean', '-fd', '-q', '-e', '.crew', '-e', '.lodge', '-e', 'node_modules', '-e', '.env', '-e', '.env.*'], { roots })
  if (typeof source === 'string' && source !== '') syncLocalEnvironment(source, path, { copyEnv: false })
  return true
}

// 复核副本是派生状态：worktree 的元数据丢了（真房：git 报 `not a git repository: …/.git/worktrees/verifier`），
// 就从源仓库把这一份重建出来继续，而不是把整间房停成“待处理”、让做完的交付烂在那里。
const rebuildWorktree = ({ path, branch, source }) => {
  if (typeof source !== 'string' || source === '') return false
  try {
    git(source, ['worktree', 'prune'])
    rmSync(path, { recursive: true, force: true })
    git(source, ['worktree', 'add', '--detach', path, branch], { roots: [dirname(path)] })
    ensureLocalExcludes(path, dirname(path))
    stripTrackedSecrets(path)
    return true
  } catch (error) {
    log.warn(`[lodge] 复核副本重建失败：${error?.message ?? error}`)
    return false
  }
}

// 对账器问“这份副本还能不能用”：目录在不在、git 还认不认它。
// 真房：`.git/worktrees/verifier` 的台账丢了，目录还在、git 一打开就报 not a git repository。
export const probeWorktree = ({ path }) => {
  if (typeof path !== 'string' || path === '') return 'skip'
  if (!existsSync(path)) return 'missing'
  try {
    executeGit(path, ['rev-parse', '--is-inside-work-tree'], { timeoutMs: 20_000 })
    return 'ok'
  } catch {
    return 'broken'
  }
}

// 复核副本是派生状态：坏了就按源仓库重建，不给房间留下一个打不开的副本。
export const repairReviewCopy = ({ path, source, branch = '' }) => {
  if (typeof path !== 'string' || path === '' || typeof source !== 'string' || source === '') return false
  // 复核副本要回到这一拍验收的候选提交，不是源仓库 HEAD；没给 ref 时才退回 HEAD。
  return rebuildWorktree({ path, branch: typeof branch === 'string' && branch !== '' ? branch : 'HEAD', source })
}

export const refreshReviewCopy = ({ path, branch, source }) => {
  if (typeof path !== 'string' || path === '' || !isWithin(scratchRoot(), path)) return { repaired: false }
  let repaired = false
  try {
    git(path, ['checkout', '--detach', '--force', branch])
  } catch (error) {
    if (!rebuildWorktree({ path, branch, source })) throw error
    repaired = true
  }
  // .lodge 是成员本地运行环境，不是交付内容：门禁靠它的 env 找到基座和渲染器。
  // 复核副本可以丢掉别的未跟踪文件，不能把这份能力一起清掉。
  git(path, ['clean', '-fdx', '-e', '.lodge'])
  stripTrackedSecrets(path)
  if (typeof source === 'string' && source !== '') syncLocalEnvironment(source, path, { copyEnv: false })
  return { repaired }
}

// 复核前把执行改动提交成候选；房间运行记录与本地环境不进入候选 commit。
// worktree 的 index 和 refs 在源仓库的 .git/worktrees 下，只声明工作副本会让基座拒绝写；
// 源仓库是产品自己声明的根，一起交给受控 git，而不是要求用户把仓库放在某个目录。
export const submit = ({ path, source = '', turnId, name }) => {
  const roots = typeof source === 'string' && source !== '' ? [source] : []
  const gitAt = args => git(path, args, { roots })
  // 不用 exclude pathspec：当 .env 被 .gitignore 忽略时，git add 会直接报 ignored 错误。
  gitAt(['add', '-A', '--', '.'])
  for (const item of LOCAL_ONLY) {
    try {
      gitAt(['reset', '-q', '--', item])
    } catch {}
  }
  // 只看真正 staged 的交付改动：工作树里只有 .crew/.env 时没有候选，不能把它当提交失败。
  const staged = gitAt(['diff', '--cached', '--name-only', '--', '.']).trim()
  if (staged === '') return null
  const message = `crew: candidate${turnId === undefined ? '' : ` ${turnId}`}${name ? ` · ${name}` : ''}`
  try {
    gitAt([...GIT_IDENTITY, 'commit', '-q', '-m', message])
  } catch (error) {
    if (/nothing to commit|no changes added to commit/i.test(String(error?.message ?? error))) {
      try {
        gitAt(['reset', '-q'])
      } catch {}
      return null
    }
    throw error
  }
  return gitAt(['rev-parse', 'HEAD']).trim()
}

// 完成/停止后清掉非交付成员工作区；保留房间交付仓库与候选分支，人仍可重建 worktree 查看。
export const pruneMembers = room => {
  const keep = typeof room.repoPath === 'string' && room.repoPath !== '' ? resolve(room.repoPath) : null
  const pruned = new Set(room.prunedMembers ?? [])
  for (const [member, path] of Object.entries(room.worktrees ?? {})) {
    if (typeof path !== 'string' || path === '') continue
    const target = resolve(path)
    if (!isWithin(scratchRoot(), target)) continue
    if (keep !== null && target === keep) continue
    if (pruned.has(member)) continue
    if (!existsSync(target)) {
      pruned.add(member)
      continue
    }
    let removed = false
    if (typeof room.sourceRepo === 'string' && room.sourceRepo !== '') {
      try {
        git(room.sourceRepo, ['worktree', 'remove', '--force', target])
        removed = true
      } catch {}
    }
    if (!removed) {
      try {
        rmSync(target, { recursive: true, force: true })
        removed = true
      } catch (error) {
        // 清理失败不吞：留下来的副本是磁盘上的孤儿，下次只能靠人找。
        log.warn(`workspace cleanup failed: ${target} ${error?.message ?? error}`)
      }
    }
    if (removed) pruned.add(member)
  }
  return [...pruned]
}

export const cleanupRoom = ({ source, workspaces }) => {
  if (!workspaces) return
  const items = [
    ...Object.values(workspaces.members ?? {}),
    ...(workspaces.integration === undefined || workspaces.integration === null ? [] : [workspaces.integration]),
  ]
  for (const item of items) {
    if (item.kind === 'worktree' || item.kind === 'verify') {
      try {
        git(source, ['worktree', 'remove', '--force', item.path])
      } catch (error) {
        log.warn(`worktree remove failed: ${item.path} ${error?.message ?? error}`)
      }
    } else {
      rmSync(item.path, { recursive: true, force: true })
    }
  }
  try { git(source, ['worktree', 'prune']) } catch {}
  const branches = [
    ...Object.values(workspaces.branches ?? {}),
    ...(workspaces.integration === undefined || workspaces.integration === null ? [] : [workspaces.integration.branch]),
  ]
  for (const branch of branches) {
    try {
      git(source, ['branch', '-D', branch])
    } catch {}
  }
  rmSync(workspaces.root, { recursive: true, force: true })
}

// 并行执行的集成 diff：从派发时的基准提交到合并后的 HEAD。
export const rangeChanges = async ({ path, base }) => {
  if (typeof base !== 'string' || base === '') return { diff: '', files: [] }
  const scope = diffScope
  const read = await gitAsync(['diff', `${base}..HEAD`, '--no-color', '--relative', '--', ...scope], path)
  if (!read.ok) return { diff: '', files: [], unread: true }
  const listing = await gitAsync(['diff', '--name-only', '--relative', `${base}..HEAD`, '--', ...scope], path)
  if (!listing.ok) return { diff: '', files: [], unread: true }
  // 已提交的改动也要能认出“哪些是这一步新加的文件”：写边界的辅助脚本放行只认新文件。
  const nameStatus = await gitAsync(['diff', '--name-status', '--relative', `${base}..HEAD`, '--', ...scope], path)
  const added = nameStatus.ok
    ? nameStatus.stdout.split('\n').filter(Boolean)
      .map(line => line.split('\t'))
      .filter(parts => parts[0] === 'A' || parts[0] === 'C')
      .map(parts => parts.at(-1))
      .filter(Boolean)
    : []
  return { diff: clip(read.stdout), files: listing.stdout.split('\n').filter(Boolean), added }
}

// 阶段起点没记下来时的兜底：执行官自己的候选提交里改了哪些文件。
export const filesInCommit = ({ path, commit }) => {
  if (typeof commit !== 'string' || commit === '') return []
  try {
    return git(path, ['show', '--name-only', '--pretty=format:', '--relative', commit, '--', ...diffScope])
      .split('\n')
      .filter(Boolean)
  } catch {
    return []
  }
}

// 结果凭证不绑定命令，仍需要阶段起点到当前 HEAD 的文件清单。
export const changedFilesSince = ({ path, base }) => {
  if (typeof base !== 'string' || base === '') return []
  try {
    return git(path, ['diff', '--name-only', '--relative', `${base}..HEAD`, '--', ...diffScope])
      .split('\n')
      .filter(Boolean)
  } catch {
    return []
  }
}

export const changes = async ({ path }) => {
  // 房间自己的运行记录与本地环境不是交付内容，不进入验收 diff。
  const scope = diffScope
  // -uall：新目录要展开成文件。默认把 `test/` 收成一行，写边界就拿不到具体哪个文件是新加的。
  const readStatus = await gitAsync(['status', '--porcelain', '--untracked-files=all', '--', ...scope], path)
  // 读不到工作区不是“干净”：调用方要能据此停下，不能把没读到当成没改动。
  if (!readStatus.ok) return { diff: '', status: '', note: '读不到工作区', files: [], unread: true }
  const status = readStatus.stdout.trim()
  if (status === '') return { diff: '', status: '', note: '', files: [] }

  const readInside = await gitAsync(['rev-parse', '--is-inside-work-tree'], path)
  const inside = readInside.ok ? readInside.stdout.trim() : ''
  if (inside !== 'true') return { diff: '', status, note: '工作文件夹不是 git 仓库，无法生成 diff', files: [] }

  const readDiff = await gitAsync(['diff', 'HEAD', '--no-color', '--relative', '--', ...scope], path)
  const readTracked = await gitAsync(['diff', 'HEAD', '--name-only', '--relative', '--', ...scope], path)
  const readUntracked = await gitAsync(['ls-files', '--others', '--exclude-standard', '--', ...scope], path)
  // 任何一次读失败都不算“读到了”：漏掉一半改动和完全没读到一样危险。
  if (!readDiff.ok || !readTracked.ok || !readUntracked.ok) {
    return { diff: '', status, note: '读不到工作区', files: [], unread: true }
  }
  let diff = readDiff.stdout
  const tracked = readTracked.stdout.split('\n').filter(Boolean)
  const untracked = readUntracked.stdout.split('\n').filter(Boolean)
  for (const file of untracked.slice(0, 20)) {
    const readFile = await gitAsync(['diff', '--no-index', '--no-color', '/dev/null', file], path)
    diff += readFile.stdout
  }
  const note = untracked.length > 20 ? `未跟踪文件 ${untracked.length} 个，diff 只取前 20 个` : ''
  return { diff: clip(diff), status, note, files: [...new Set([...tracked, ...untracked])].slice(0, 200) }
}

// 完成时的结论 commit：房间记录即使被 .gitignore 忽略也要跟着走；交付文件按正常忽略规则。
// 提交信息描述这间房改了什么，不重复目标原句。
export const commitMessageOf = ({ room, files = [] }) => {
  const names = [...new Set(files
    .filter(file => typeof file === 'string' && file !== '')
    .map(file => file.split(/[\\/]/).pop())
    .filter(name => typeof name === 'string' && name !== ''))]
  if (names.length === 0) return `room: ${room?.name ?? 'update'}`
  const shown = names.slice(0, 4)
  const rest = names.length > shown.length ? ` 等 ${names.length} 个文件` : ''
  return `room: 更新 ${shown.join('、')}${rest}`
}

export const persistRoom = ({ room, files = [] }) => {
  const repo = roomRootOf(room)
  const rel = relative(repo, roomDir(room))
  if (rel === '' || rel.startsWith('..')) {
    log.error(`room commit skipped: ${room.id} 不在目标仓库 ${repo} 内`)
    return false
  }
  const canon = path => {
    try {
      return realpathSync(path)
    } catch {
      return resolve(path)
    }
  }
  const rootReal = canon(repo)
  const isLocalOnly = file => file.split(/[\\/]/).some(part => LOCAL_ONLY.includes(part))
  const extra = files
    .filter(file => typeof file === 'string' && file !== '')
    .map(file => relative(rootReal, canon(file)))
    .filter(file => file !== '' && !file.startsWith('..') && !file.startsWith('/') && !isLocalOnly(file))
  const paths = [...new Set([rel, ...extra])]
  try {
    git(repo, ['add', '-f', '-A', '--', rel])
    if (extra.length > 0) git(repo, ['add', '-A', '--', ...extra])
    const status = git(repo, ['status', '--porcelain', '--', ...paths])
    if (status.trim() === '') return true
    git(repo, [...GIT_IDENTITY, 'commit', '-q', '-m', commitMessageOf({ room, files: extra }), '--', ...paths])
    log.info(`room committed: ${room.id} ${paths.join(' ')}`)
    return true
  } catch (error) {
    log.error(`room commit failed: ${room.id} ${paths.join(' ')}`, error.stderr?.toString() ?? error.message)
    return false
  }
}
