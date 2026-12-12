#!/usr/bin/env node
import { realpathSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureDirInside, isWithin } from '../workspace/paths.js'
import { remoteResourceRefsOf } from '../html-resources.js'
import { createInterface } from 'node:readline'
import { normalizeAskDecision } from '../../../shared/decision.js'
import { verdictDecisionOf, verdictInputError } from '../../../shared/judgment.js'
import { CONTRACT_COVERS_RULE, CONTRACT_EXAMPLE_RULE, MAX_EXAMPLE_FIELD, ambiguousExampleOf, ambiguousExampleText, clauseIdOf, coverageTextMatches } from '../../../shared/contract.js'
import { normalizeCrewProposal } from '../../../shared/crew-proposal.js'
import { normalizeProof, proofSupported } from '../../../shared/proof.js'
import { proofManifestProblem } from '../../../shared/proof-manifest.js'
import { renderToolAvailabilityOf } from '../capability-envelope.js'
import { randomUUID } from 'node:crypto'

// 房间内置工具：判定类只接结构化字段；渲染/比较只碰成员自己的工作区，渲染器由基座声明。
// Lodge 从回合活动里读取判定工具入参，因此那部分只负责校验并回执。
// 复核上下文由 Lodge 写在验收员自己的副本里（.crew/gate-context.json）：这一阶段要覆盖的契约要求。
// 有了它，覆盖表写错 clauseId 能在同一个回合里被当场退回，不用等回合结束、房间再起一回合。
const gateContextOf = () => {
  try {
    const file = join(process.cwd(), '.crew', 'gate-context.json')
    // 软链指到工作区外时不读：门禁上下文只认平台写进这个工作区的那一份。
    if (!isWithin(process.cwd(), file) || !existsSync(file)) return null
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed !== null && typeof parsed === 'object' && (Array.isArray(parsed.requirements) || parsed.environment !== undefined)
      ? parsed
      : null
  } catch {
    return null
  }
}


// 成员环境里的事实：基座声明的地址和渲染器。工具只读它，不猜端口或路径。
// `.lodge/env` 在工作区里，成员能改写；基座地址以平台启动这个进程时给的 env 为准，
// 文件里的值只能补渲染器这类成员侧事实，不能把工具请求带到别的地址。
const memberEnvOf = () => {
  const values = {}
  try {
    const envPath = join(process.cwd(), '.lodge', 'env')
    // 文件被换成指到工作区外的软链时不读：成员自己的环境事实也有边界。
    if (!isWithin(process.cwd(), envPath)) throw new Error('env outside workspace')
    const text = readFileSync(envPath, 'utf8')
    for (const line of text.split('\n')) {
      if (line.startsWith('#') || !line.includes('=')) continue
      const at = line.indexOf('=')
      values[line.slice(0, at).trim()] = line.slice(at + 1).trim()
    }
  } catch {}
  const platformBase = typeof process.env.LODGE_BASE_URL === 'string' ? process.env.LODGE_BASE_URL.trim() : ''
  if (platformBase !== '') values.LODGE_BASE_URL = platformBase
  return values
}

// 工具的路径只在成员自己的工作区里：输入必须存在且真实路径在根内；输出目录建之前也先验。
const workspacePathOf = (value, { mustExist = false } = {}) => {
  if (typeof value !== 'string' || value.trim() === '') return null
  const root = process.cwd()
  const absolute = resolve(root, value.trim())
  if (!isWithin(root, absolute)) return null
  if (mustExist && !existsSync(absolute)) return null
  return absolute
}

// 交回的 HTML 要能离线打开：样式、字体、图片放在工作区里（或内联），不依赖 CDN。
// 这不是提示词，是提交门：有外链就退回去，执行官在还能改的时候看到。
const offlineVisualIssuesOf = files => {
  const issues = []
  for (const file of files) {
    if (!/\.html?$/i.test(file)) continue
    const path = workspacePathOf(file, { mustExist: true })
    if (path === null) continue
    let html = ''
    try {
      html = readFileSync(path, 'utf8')
    } catch {
      continue
    }
    const remote = remoteResourceRefsOf(html).slice(0, 6)
    if (remote.length > 0) issues.push({ file, remote })
  }
  return issues
}

const tailOf = text => String(text ?? '').trim().split('\n').slice(-3).join('\n').slice(-600)

const parseFacts = text => {
  const line = String(text ?? '').trim().split('\n').filter(Boolean).at(-1) ?? ''
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

// 基座入口的同步桥在适配层（server/*-bridge.mjs）；这里只交地址和请求。
const CAPTURE_BRIDGE = fileURLToPath(new URL('../../base-capture-bridge.mjs', import.meta.url))
const RUN_BRIDGE = fileURLToPath(new URL('../../base-run-bridge.mjs', import.meta.url))
const shellQuote = value => `'${String(value).replaceAll("'", "'\\''")}'`

const runInSandbox = (baseUrl, payload, timeoutMs = 120_000) => {
  const result = spawnSync(process.execPath, [RUN_BRIDGE], {
    input: JSON.stringify({ baseUrl, payload }),
    encoding: 'utf8',
    timeout: timeoutMs + 5_000,
    maxBuffer: 4 * 1024 * 1024,
  })
  const parsed = parseFacts(result.stdout)
  if (parsed === null) return { status: 0, error: tailOf(result.stderr || result.stdout) }
  return parsed
}

const localRenderBin = () => {
  const path = join(process.cwd(), '.lodge', 'bin', process.platform === 'win32' ? 'lodge-render.exe' : 'lodge-render')
  return existsSync(path) ? path : null
}

// 基座声明了地址、工作区里又有渲染器副本时，渲染命令交给基座的受限执行：
// 进程树、内存、磁盘和断网都由基座守，MCP 进程不直接跑 agent 的输入。
// 基座给平台 MCP 进程打的“你在回合沙箱里”标记：此时基座回环不可达是已知边界，
// 但渲染器副本就在同一个沙箱里；直接跑它不会比成员自己跑得到更多权限。
// 没有这个标记时绝不本地跑：平台 MCP 若在沙箱外，成员可改的二进制不能直接执行。
const localSandboxedRender = (bin, argv, timeoutMs) => {
  const run = spawnSync(bin, argv, {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
  })
  if (run.error !== undefined && run.error !== null) {
    return { error: String(run.error.message ?? run.error) }
  }
  if (run.status !== 0) return { error: tailOf(run.stderr || run.stdout) }
  const facts = parseFacts(run.stdout)
  return facts === null ? { error: '渲染没有返回结果' } : { facts }
}

const sandboxRender = (argv, timeoutMs) => {
  const baseUrl = memberEnvOf().LODGE_BASE_URL
  const bin = localRenderBin()
  if (typeof baseUrl !== 'string' || baseUrl === '' || bin === null) return null
  const command = [bin, ...argv].map(shellQuote).join(' ')
  const result = runInSandbox(
    baseUrl,
    { work: process.cwd(), command, roots: [process.cwd()], timeoutMs },
    timeoutMs,
  )
  if (result.status === 0) {
    // 沙箱里的平台工具连不上基座：走同一个沙箱里的渲染器副本，而不是把基座端口放开。
    if (process.env.LODGE_IN_TURN_SANDBOX === '1') {
      return localSandboxedRender(bin, argv, timeoutMs)
    }
    return { error: result.error ?? '基座连不上' }
  }
  if (result.status !== 200) return { error: tailOf(result.body) }
  const run = parseFacts(result.body)
  if (run === null) return { error: '基座没有返回结果' }
  if (run.code !== 0) return { error: tailOf(run.stderr || run.stdout) }
  const facts = parseFacts(run.stdout)
  return facts === null ? { error: '渲染没有返回结果' } : { facts }
}
const postCapture = (baseUrl, payload, timeoutMs = 120_000) => {
  const result = spawnSync(process.execPath, [CAPTURE_BRIDGE], {
    input: JSON.stringify({ baseUrl, payload }),
    encoding: 'utf8',
    timeout: timeoutMs + 5_000,
    maxBuffer: 4 * 1024 * 1024,
  })
  const parsed = parseFacts(result.stdout)
  if (parsed === null) return { status: 0, error: tailOf(result.stderr || result.stdout) }
  return parsed
}

const claimFileOf = () => join(process.cwd(), '.crew', 'claim.json')
const normalizeClaimFile = value => String(value ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '')
const readClaim = () => {
  try {
    const file = claimFileOf()
    if (!isWithin(process.cwd(), file)) return null
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

// 契约要求里没被覆盖的那几条：id 对得上，或说的话对得上，都算覆盖。
// 只要求覆盖“平台判不了”的那几条：判得了的要求不用验收员复述，平台自己的事实更强。
const missingRequirementsOf = (context, coverage) => {
  const entries = Array.isArray(coverage) ? coverage : []
  return (Array.isArray(context?.requirements) ? context.requirements : [])
    .filter(requirement => requirement?.needsYou !== false)
    .filter(requirement => !entries.some(entry => {
    const id = clauseIdOf(entry?.clauseId)
    return (id !== '' && id === clauseIdOf(requirement.id)) || coverageTextMatches(entry, requirement.statement)
  }))
}

const FINDING_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', maxLength: 200 },
    severity: { type: 'string', enum: ['blocker', 'major', 'minor'] },
    evidence: { type: 'string', maxLength: 2000 },
    check: { type: 'string', maxLength: 300, description: '你实际跑的哪条检查或目标哪一行会因它失败；不通过时 blocker/major 必填。' },
  },
  required: ['title'],
  additionalProperties: false,
}

// 通过时必须逐条写清 needsYou 的要求对应哪份亲手核对的证据；没有这类要求时可以为空。
const COVERAGE_SCHEMA = {
  type: 'object',
  properties: {
    clauseId: { type: 'string', maxLength: 40, description: '契约要求的 id；契约房里必填。' },
    item: { type: 'string', maxLength: 300, description: '契约要求或本步交付物里的要求原文。' },
    evidence: { type: 'string', maxLength: 500, description: '你实际读了哪个文件、跑了哪条检查、看到什么。' },
  },
  required: ['item', 'evidence'],
  additionalProperties: false,
}

// 只能人判断的要求：验收员逐条给结论和证据，平台按这份表检查有没有漏判。
const JUDGMENTS_SCHEMA = {
  type: 'object',
  properties: {
    clauseId: { type: 'string', maxLength: 40, description: '契约要求的 id。' },
    decision: { type: 'string', enum: ['pass', 'fail', 'uncertain'] },
    evidence: { type: 'string', maxLength: 500, description: '你依据什么判断；证据不足以判断时写 uncertain，并在 evidence 里说清缺什么，不要猜。' },
    evidenceRefs: {
      type: 'array',
      maxItems: 6,
      items: { type: 'string', maxLength: 240 },
      description: '判通过时引用的真实证据 id：file:<改动文件>、check:<gate-context 里的检查 id>、preview:<预览 id>。文字说明不能单独当证据。',
    },
  },
  required: ['clauseId', 'decision', 'evidence'],
  additionalProperties: false,
}

// 覆盖缺口：不是“实现不对”，而是“这条要求没有被检查盯住”。
const COVERAGE_GAP_SCHEMA = {
  type: 'object',
  properties: {
    clauseId: { type: 'string', maxLength: 40, description: '契约要求的 id。' },
    why: { type: 'string', maxLength: 500, description: '现有检查为什么覆盖不到这条要求。' },
  },
  required: ['clauseId', 'why'],
  additionalProperties: false,
}

// 契约矛盾：两条要求/例子互斥，交付不可能同时满足；交给规划师改契约，不派执行官重做。
const CONTRACT_CONFLICT_SCHEMA = {
  type: 'object',
  properties: {
    clauseIds: {
      type: 'array',
      minItems: 2,
      maxItems: 3,
      items: { type: 'string', maxLength: 40 },
      description: '互相矛盾的两条（或三条）契约要求 id。',
    },
    why: { type: 'string', maxLength: 500, description: '这两条为什么不能同时成立；写清各自要求什么。' },
  },
  required: ['clauseIds', 'why'],
  additionalProperties: false,
}

// 验收员的反例尝试：每条是一个能在复核副本里跑的检查；跑红就是找到反例。
const FALSIFY_SCHEMA = {
  type: 'object',
  properties: {
    clause: { type: 'string', maxLength: 40 },
    command: { type: 'string', maxLength: 500 },
    note: { type: 'string', maxLength: 300 },
  },
  required: ['command'],
  additionalProperties: false,
}

export const GATE_TOOLS = Object.freeze([
  {
    name: 'submit_verdict',
    description: '提交这一步的验收判定：通过 或 不通过。你的职责只有两件事：检查有没有覆盖目标；契约里只能人判断的要求成不成立。平台的验收检查会先跑一遍；任何一条没跑绿，判通过会被改判退回。通过必须覆盖 gate-context 里 needsYou 的要求（逐条写要求和你核对的证据；没有这类要求时 coverage 写空数组），并在 judgments 里逐条判断契约里只能人判断的要求和有例子的要求（pass/fail + 证据；例子写你亲手跑出来的结果）；通过还必须写 outsideDiff（diff 之外的风险；没有就写「无」）；检查覆盖不到的要求写进 coverageGaps，有覆盖缺口不能判通过。不通过必须落在契约检查/例子在交付上没通过、judgments 的 fail、coverageGaps（契约漏了行为），或 contractConflicts（契约要求/例子互相矛盾，交付不可能同时满足）上；只凭“我看代码不对”的退回无效。发现契约自己矛盾时写 contractConflicts，它会交给规划师改契约，不会让执行官重做；证据不足以判断时在 judgments 里写 uncertain，平台会交给规划师补验收方式，不把不确定当通过或退回。falsify 的 command 最多 500 字：更长的检查写进仓库脚本，命令只调用它。调用后不用再把 JSON 写进回复。',
    inputSchema: {
      type: 'object',
      properties: {
        decision: { type: 'string', enum: ['通过', '不通过', 'PASS', 'REJECT'] },
        reason: { type: 'string', maxLength: 2000 },
        findings: { type: 'array', items: FINDING_SCHEMA, maxItems: 10 },
        outsideDiff: { type: 'string', maxLength: 500 },
        coverage: {
          type: 'array',
          maxItems: 12,
          items: COVERAGE_SCHEMA,
          description: '平台判不了的那几条要求（提示词里列出来的）：逐条写要求原文和你的证据。平台已经跑过的要求不用复述，在 reason 里一句话说清核对过什么。',
        },
        judgments: {
          type: 'array',
          maxItems: 6,
          items: JUDGMENTS_SCHEMA,
          description: '只能人判断的要求，以及契约给了例子的要求：逐条写 pass/fail/uncertain 和证据（例子写你亲手跑出来的结果）；判通过的每一条用 evidenceRefs 引用真实证据（改动文件、平台检查或预览 id）；通过时 pass 之外只能是 uncertain——平台会交给规划师补验收方式，不把不确定当通过或退回。',
        },
        coverageGaps: {
          type: 'array',
          maxItems: 6,
          items: COVERAGE_GAP_SCHEMA,
          description: '检查覆盖不到的要求：写清哪条要求、为什么现有检查盯不住它。有缺口不能判通过。',
        },
        contractConflicts: {
          type: 'array',
          maxItems: 4,
          items: CONTRACT_CONFLICT_SCHEMA,
          description: '契约自己矛盾：两条要求或例子互斥，交付不可能同时满足（各自写清哪两条、为什么）。平台交给规划师改契约，不派执行官重做；有矛盾不能判通过。',
        },
        falsify: {
          type: 'array',
          maxItems: 3,
          items: FALSIFY_SCHEMA,
          description: '通过必填：至少一次反例尝试；command 会在复核副本里执行，跑红就说明找到了反例。',
        },
        protectedFiles: {
          type: 'array',
          maxItems: 20,
          items: { type: 'string', maxLength: 200 },
          description: '这次改动里包含的受保护文件（锁文件、包清单、CI/配置、.env）；通过时必须逐条列出并确认，否则判定无效。',
        },
      },
      required: ['decision', 'reason'],
      additionalProperties: false,
    },
  },
  {
    name: 'submit_decision',
    description: '规划师收到验收退回时用它提交决定（返工或交给人）。判定一律先调用本工具；调用后不用再把 JSON 写进回复。',
    inputSchema: {
      type: 'object',
      properties: {
        decision: { type: 'string', enum: ['rework', 'human'] },
        reason: { type: 'string', maxLength: 2000 },
        actionRequired: { type: 'string', maxLength: 1000 },
        options: {
          type: 'array',
          maxItems: 3,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', maxLength: 40 },
              title: { type: 'string', maxLength: 120 },
              detail: { type: 'string', maxLength: 300 },
              action: { type: 'string', enum: ['accept', 'rework'] },
            },
            required: ['title', 'action'],
            additionalProperties: false,
          },
        },
      },
      required: ['decision', 'reason'],
      additionalProperties: false,
    },
  },
  {
    name: 'submit_work',
    description: '交回这一步的结果：一句摘要 + 这次改动的文件清单（相对仓库根）+ 你做到的契约要求 id + 证明。证明放在 proof 字段里：kind 为 "command" 时，entry 写一条能重跑的命令，steps 里每条写 run，并用 outcomes 标出它证明的契约要求 id；平台在干净副本里跑它，并把结果映射到验收。平台当前只执行 command 类型的证明；其他 kind 会原样交给验收员或人判断，不会硬跑。不要把证明写成工作区文件，也不要用 checks。平台以这次提交为准，不用回复里的文字当结果；没有调用它，这一回合就不算交回。交付物没齐、被卡住时不要调用，直接在回复里说明卡在哪。',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string', minLength: 1, maxLength: 2000 },
        files: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: { type: 'string', minLength: 1, maxLength: 400 },
        },
        outcomes: {
          type: 'array',
          maxItems: 50,
          items: { type: 'string', minLength: 1, maxLength: 40 },
          description: '这一步的契约要求 id 里，你这次做到的几条（工作包上写的 clauseIds）。',
        },
        proof: {
          type: 'object',
          description: '这一步的证明。平台当前执行 command；其他类型交给验收员或人。',
          properties: {
            kind: { type: 'string', minLength: 1, maxLength: 40 },
            entry: { type: 'string', maxLength: 2000, description: 'kind=command 时必须给：一条能重跑的命令。' },
            steps: {
              type: 'array',
              maxItems: 8,
              items: {
                type: 'object',
                properties: {
                  run: { type: 'string', maxLength: 2000 },
                  outcomes: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 40 } },
                },
                required: ['run'],
                additionalProperties: false,
              },
            },
            summary: { type: 'string', maxLength: 1000, description: '非 command 证明可写一句说明。' },
            note: { type: 'string', maxLength: 1000 },
          },
          required: ['kind'],
          additionalProperties: false,
        },
        claimId: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: '这一步的 claim id：用 lodge_gate_claim_task 返回的 claimId，或 .crew/gate-context.json 里的 claim.dispatchId。没有它，平台无法把结果绑到这次派发。',
        },
      },
      required: ['summary', 'files'],
      additionalProperties: false,
    },
  },
  {
    name: 'claim_task',
    description: '开工前认领这一步：next 写你打算做的下一步，files 写你打算改的文件（只能在派发允许的范围内），claimId 用 .crew/gate-context.json 里的 claim.dispatchId。认领之后才能调用 submit_work；没有认领或 claimId 对不上会被当场拒绝。',
    inputSchema: {
      type: 'object',
      properties: {
        next: { type: 'string', minLength: 1, maxLength: 500 },
        files: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: { type: 'string', minLength: 1, maxLength: 400 },
        },
        claimId: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: '这一步的 claim id：.crew/gate-context.json 里的 claim.dispatchId。',
        },
      },
      required: ['next', 'files', 'claimId'],
      additionalProperties: false,
    },
  },
  {
    name: 'submit_plan',
    description: `提交这一轮的目标契约、方案和队伍：契约写清可观察结果、边界、非目标和假设；每个阶段写清交付物、工作包和执行官（每位只写 engine；name 可以留空，默认用角色名“执行官”；模型由引擎自己决定，不要写）。每个工作包写清它负责的 clauseIds，阶段里的每条契约要求都要落到一个包。每条可观察结果写 covers（填目标句子 id，如 g1、g2，或原句）：${CONTRACT_COVERS_RULE}一个 cover 只填连续的一段；跨过中间内容就拆成多条。有先后依赖的要求写 dependsOn（只填更早步骤的契约 id）；依赖是给下一棒的上下文，平台按步骤顺序执行，不会因此多开一层调度。目标里每一句都要有着落：被某条要求的 covers 引用，或写进 nonGoals 并说明这次不做。每条可观察结果写 acceptance：能亲眼看到的用 {kind:"evidence", examples:[{input, expect}, …]}——1 到 4 条：一条正常路径、其余挑边界。input 写用户会做的操作或在哪看，expect 写应当看到的结果；例子是期望不是命令，平台不执行它，验收员对照执行官交回的实际输出判。每条 acceptance 再写 visual：这个结果本身是一张图、或必须在渲染结果上判断时写 true，文字或检查就够时写 false。视觉分工写死：图的客观事实（渲染成立、非空白、尺寸/格式）用 {kind:"evidence", visual:true}，平台做客观检查，验收员按例子核对交付的实际输出；画面内容或美感（完整、像不像、风格）必须用 {kind:"judgment", visual:true, why}，交付后由人看，验收员不替你签这个字。只读输入里需要看图的，写进 plan.visualInputs，并且必须同时写进 plan.inputs。这里只处理图片/渲染图，不处理视频。${CONTRACT_EXAMPLE_RULE}检查命令由执行官在 lodge_gate_submit_work 的 proof 字段交回时给；只能人判断的用 {kind:"judgment", why}。你不用猜代码里的命令。工作包只写这一步产出的文件；只读的文件写进 plan.inputs，别把输入当成要交付的文件。证明不写进工作包，也不是工作区文件；执行官交回时通过 proof 字段提交。验收员不用写：平台按阶段结构开（普通一位，并行或受保护文件两位，优先不同厂商）。调用后不用再把 JSON 写进回复；平台会校验并开通成员。`,
    inputSchema: {
      type: 'object',
      properties: {
        why: { type: 'string', maxLength: 1000 },
        assumptions: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 300 } },
        notDoing: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 300 } },
        contract: {
          type: 'object',
          properties: {
            outcomes: {
              type: 'array',
              minItems: 1,
              maxItems: 6,
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string', maxLength: 40 },
                  statement: { type: 'string', maxLength: 300 },
                  observable: { type: 'string', maxLength: 300 },
                  covers: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 3,
                    items: { type: 'string', minLength: 1, maxLength: 300 },
                    description: '目标句子的 id（g1、g2，推荐）或目标里对应的一到三句原话；填 id 时平台会还原成原句。',
                  },
                  dependsOn: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 4,
                    items: { type: 'string', maxLength: 40 },
                    description: '这条要求依赖哪些更早步骤的契约 id；只能填更早步骤的要求。',
                  },
                  acceptance: {
                    type: 'object',
                    properties: {
                      kind: { type: 'string', enum: ['evidence', 'judgment'] },
                      why: { type: 'string', maxLength: 300 },
                      visual: {
                        type: 'boolean',
                        description: '这个结果本身是一张图或必须在渲染结果上判断时写 true；文字或检查就够时写 false。',
                      },
                      examples: {
                        type: 'array',
                        minItems: 1,
                        maxItems: 4,
                        items: {
                          type: 'object',
                          properties: {
                            input: { type: 'string', maxLength: MAX_EXAMPLE_FIELD },
                            expect: { type: 'string', maxLength: MAX_EXAMPLE_FIELD },
                          },
                          required: ['input', 'expect'],
                          additionalProperties: false,
                        },
                      },
                    },
                    required: ['kind'],
                    additionalProperties: false,
                  },
                },
                required: ['statement', 'observable', 'covers'],
                additionalProperties: false,
              },
            },
            boundaries: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 300 } },
            nonGoals: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 300 } },
            assumptions: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 300 } },
          },
          required: ['outcomes'],
          additionalProperties: false,
        },
        plan: {
          type: 'object',
          properties: {
            inputs: {
              type: 'array',
              maxItems: 20,
              items: { type: 'string', maxLength: 200 },
              description: '这一步只读的文件（原图、输入数据、检查脚本等）：不写它、但要用它的路径写这里。工作包只写这一步产出的文件。',
            },
            visualInputs: {
              type: 'array',
              maxItems: 20,
              items: { type: 'string', maxLength: 200 },
              description: 'inputs 里需要看图才能用的文件（图片/HTML），必须是 inputs 的子集。',
            },
            stages: {
              type: 'array',
              minItems: 1,
              maxItems: 3,
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string', maxLength: 80 },
                  deliverable: { type: 'string', maxLength: 500 },
                  clauseIds: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string', maxLength: 40 } },
                  behavior: { type: 'string', enum: ['change', 'preserve'] },
                  packages: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 3,
                    items: {
                      type: 'object',
                      properties: {
                        title: { type: 'string', maxLength: 80 },
                        files: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'string', maxLength: 200 } },
                        clauseIds: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string', maxLength: 40 } },
                      },
                      required: ['title', 'files', 'clauseIds'],
                      additionalProperties: false,
                    },
                  },
                },
                required: ['title', 'deliverable', 'clauseIds'],
                additionalProperties: false,
              },
            },
          },
          required: ['stages'],
          additionalProperties: false,
        },
        crew: {
          type: 'object',
          properties: {
            executors: {
              type: 'array',
              minItems: 1,
              maxItems: 3,
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string', maxLength: 32 },
                  engine: { type: 'string', maxLength: 80 },
                },
                required: ['engine'],
                additionalProperties: false,
              },
            },
          },
          required: ['executors'],
          additionalProperties: false,
        },
      },
      required: ['contract', 'plan', 'crew'],
      additionalProperties: false,
    },
  },
  {
    name: 'amend_acceptance',
    description: `验收员指出某条要求既没被检查盯住、也不该交给人时，用它改这条要求的验收方式：能亲眼看到就写 evidence 并给一组 examples（每项 input 和 expect；一条正常路径、几条边界），只能人判就写 judgment 并写清理由。input 写用户会做的操作或在哪看，expect 写应当看到的结果；例子是期望不是命令，平台不执行它，验收员对照执行官交回的实际输出判。这个结果是图或必须在渲染结果上判断时写 visual:true，否则写 visual:false。视觉分工同 submit_plan：客观事实用 {kind:"evidence", visual:true}，画面内容或美感用 {kind:"judgment", visual:true}，后者交付后由人看；只处理图片/渲染图，不处理视频。${CONTRACT_EXAMPLE_RULE}平台会按新要求重新复核；不要改实现。`,
    inputSchema: {
      type: 'object',
      properties: {
        outcomeId: { type: 'string', maxLength: 40, description: '要改的契约要求 id。' },
        kind: { type: 'string', enum: ['evidence', 'judgment'] },
        visual: {
          type: 'boolean',
          description: '这个结果本身是一张图或必须在渲染结果上判断时写 true；文字或检查就够时写 false。',
        },
        why: { type: 'string', maxLength: 300, description: 'kind=judgment 时写清为什么机器判不了。' },
        examples: {
          type: 'array',
          minItems: 1,
          maxItems: 4,
          description: 'kind=evidence 时的期望组：每项 input（用户会做的操作或在哪看）和 expect（应当看到的结果）；平台不执行，验收员对照实际输出判。',
          items: {
            type: 'object',
            properties: {
              input: { type: 'string', maxLength: MAX_EXAMPLE_FIELD },
              expect: { type: 'string', maxLength: MAX_EXAMPLE_FIELD },
            },
            required: ['input', 'expect'],
            additionalProperties: false,
          },
        },
      },
      required: ['outcomeId', 'kind'],
      additionalProperties: false,
    },
  },
  {
    name: 'ask_decision',
    description: '遇到会改变结果、且你无法从目标推断用户偏好的关键分叉时，用它给用户一张决策卡：2–3 条具体路径，每条写清选完会发生什么，再推荐一条，并标明能不能事后改（reversible）。能事后改的卡，用户不在时平台会按推荐项继续；不能事后改的卡会一直等人。问题、标题和后果都用普通人的话说清要决定什么；不写内部词（契约、阶段、gate、验收员、模型）。这是建议：由人做选择，暂停、恢复和能不能现在出卡由系统决定。不要用聊天提问代替这张卡；不影响结果的细节自己写死继续。字符范围、命名、格式、排序这类有常见默认的细节，自己定并写进假设，不要为它停房间。',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', maxLength: 500 },
        options: {
          type: 'array',
          minItems: 2,
          maxItems: 3,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', maxLength: 40 },
              title: { type: 'string', maxLength: 80 },
              effect: { type: 'string', maxLength: 240 },
            },
            required: ['id', 'title', 'effect'],
            additionalProperties: false,
          },
        },
        recommended: { type: 'string', maxLength: 40 },
        reversible: {
          type: 'boolean',
          description: '这条选择能不能事后改：配色、范围、顺序这类能改的写 true，没人回时平台按推荐项继续；花钱、对外发布、删除这类不能改的写 false，会一直等你。',
        },
        reason: { type: 'string', maxLength: 2000 },
      },
      required: ['question', 'options', 'recommended', 'reversible', 'reason'],
      additionalProperties: false,
    },
  },
  {
    name: 'ask_question',
    description: '缺少无法从目标、证据或仓库推断出的事实时，只问用户一个核心问题。它会让房间暂停等回答；不要用它代替决策卡，也不要在聊天里只问一句。方案怎么拆、要几位执行官、平台会怎么校验这类事自己定，不要问用户。',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', maxLength: 500 },
      },
      required: ['question'],
      additionalProperties: false,
    },
  },
  {
    name: 'rewind_stage',
    description: '把工作退回到指定步骤，后面的步骤全部重来。只有用户明确要求退回或重做前面某一步时，规划师才调用；不要让用户去找按钮。',
    inputSchema: {
      type: 'object',
      properties: {
        stage: { type: 'integer', minimum: 1, maximum: 20 },
        note: { type: 'string', maxLength: 4000 },
      },
      required: ['stage', 'note'],
      additionalProperties: false,
    },
  },
  {
    name: 'stop_round',
    description: '用户说停、不想继续，或你判断这一轮不值得再往下做时，用它建议停下并写清理由；系统会在没有进行中的执行和复核时停住，不打断正在跑的回合。停完只回一句建议已提交，不派活、不 @ 任何人。',
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', maxLength: 2000 },
      },
      required: ['reason'],
      additionalProperties: false,
    },
  },
  {
    name: 'resume_round',
    description: '房间的这一轮已经停下、而用户的意思是接着做时，用它把同一轮接回来继续；只接回停下的这一轮，不改目标，也不开新一轮。',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'request_scope',
    description: '这一步要改的文件之外，还有必须动的文件：在改之前用它申请，一次一个路径（相对仓库根）。平台只放行不属于别人的文件；放行后它会算进这次交付。回合中先改包外文件会被当场停下。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', maxLength: 200, description: '要改的文件路径，相对仓库根。' },
        why: { type: 'string', maxLength: 200, description: '为什么必须动它，一句话。' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'render_image',
    description: '把工作区里的 HTML 或 SVG 渲成 PNG：SVG 由基座的渲染器渲染，HTML 由基座的浏览器入口渲染（整轮不出网）。source 写相对工作区/仓库根的路径；out 默认 .lodge/preview/<文件名>.png。可以给 width/height（逻辑像素）、scale（1–3，2x/3x 导出）、background（#RRGGBB 或 transparent）、clip（输出像素里的 x,y,w,h）。返回 out、尺寸和 sha256；要亲眼看图时再用 Read 打开 out。',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', minLength: 1, maxLength: 400 },
        out: { type: 'string', maxLength: 400 },
        width: { type: 'integer', minimum: 1, maximum: 3840 },
        height: { type: 'integer', minimum: 1, maximum: 3840 },
        scale: { type: 'number', minimum: 1, maximum: 3 },
        background: { type: 'string', maxLength: 20, description: '#RRGGBB、#RRGGBBAA、transparent 或 checker（透明设计稿的棋盘格底）。' },
        clip: { type: 'array', minItems: 4, maxItems: 4, items: { type: 'integer' } },
        timeoutMs: { type: 'integer', minimum: 1_000, maximum: 120_000 },
      },
      required: ['source'],
      additionalProperties: false,
    },
  },
  {
    name: 'compare_images',
    description: '比较两张 PNG：返回 changed / total / ratio / maxDelta / meanDelta；给 out 时再写一张差异图（不同像素标红）。改图、修图前后对比用这个。',
    inputSchema: {
      type: 'object',
      properties: {
        a: { type: 'string', minLength: 1, maxLength: 400 },
        b: { type: 'string', minLength: 1, maxLength: 400 },
        out: { type: 'string', maxLength: 400 },
        threshold: { type: 'integer', minimum: 0, maximum: 255 },
      },
      required: ['a', 'b'],
      additionalProperties: false,
    },
  },
])

const reply = (id, result) => ({ jsonrpc: '2.0', id, result })
const failure = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } })
// 交回的检查必须在自己的交付上是绿的：红的当场退回，别等复核再白退一轮。
// 在成员自己的回合沙箱里跑（和它用 bash 跑同一条命令同一层边界）；跑不起来或超时就不判，
// 交给复核那条路——这里只回答一个机械事实：“在你现在这份交付上，它过不过。”
const CHECK_TIMEOUT_MS = 60_000
const CHECK_OUTPUT_LIMIT = 400
const checkOnDelivery = command => {
  const result = spawnSync('sh', ['-c', command], {
    cwd: process.cwd(),
    timeout: CHECK_TIMEOUT_MS,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  })
  if (result.error !== undefined || result.status === null) return null
  if (result.status === 0) return null
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim()
  return { exit: result.status, output: output.slice(-CHECK_OUTPUT_LIMIT) }
}

// 交回时按契约例子自查：复核会在干净副本里原样跑同一组例子。
// 只回显、不拒收——例子本身写错时由规划师改，执行官不该为了对上例子去改契约或绕开实现。
const toolFailure = (id, text) => reply(id, { content: [{ type: 'text', text }], isError: true })
const toolOk = (id, text, structuredContent) => reply(id, {
  content: [{ type: 'text', text }],
  structuredContent,
})

const plannerDecision = value => {
  const raw = String(value ?? '').trim().toLowerCase()
  if (raw === 'rework' || raw === '返工' || raw === '重做') return 'rework'
  if (raw === 'human' || raw === 'handoff' || raw === '交给人' || raw === '人工' || raw === '转人工') return 'human'
  return null
}

const callTool = (id, params) => {
  const name = typeof params?.name === 'string' ? params.name : ''
  const args = params?.arguments ?? params?.input ?? {}
  if (name === 'ask_question') {
    const question = String(args.question ?? '').trim().slice(0, 500)
    if (question === '') return toolFailure(id, '缺少 question：请只写一个核心问题。')
    return toolOk(id, `已把问题发给用户：${question}`, { ok: true, kind: 'question', question })
  }
  // 继续不需要理由：用户说一句「接着做」就够了。
  if (name === 'resume_round') return toolOk(id, '已收到继续请求。', { ok: true })
  if (name === 'amend_acceptance') {
    const outcomeId = String(args.outcomeId ?? '').trim().slice(0, 40)
    if (outcomeId === '') return toolFailure(id, '缺少 outcomeId：要改契约里的哪条要求。')
    if (args.kind === 'evidence') {
      // 一组例子：老的单条写法也认，归一化后一律是数组。
      const raw = Array.isArray(args.examples)
        ? args.examples
        : (args.input === undefined && args.expect === undefined ? [] : [{ input: args.input, expect: args.expect }])
      // 存的必须是那条要原样跑的命令：截断后平台跑的是另一条命令，会判出假的“没做到”。
      for (const item of raw) {
        for (const field of ['input', 'expect']) {
          const value = typeof item?.[field] === 'string' ? item[field].trim() : ''
          if (value.length > MAX_EXAMPLE_FIELD) {
            return toolFailure(id, `例子的 ${field} 太长（${value.length} 字，上限 ${MAX_EXAMPLE_FIELD}）：把长命令写进仓库里的脚本，例子只调用它。`)
          }
        }
      }
      const examples = raw
        .map(item => ({ input: String(item?.input ?? '').trim().slice(0, 200), expect: String(item?.expect ?? '').trim().slice(0, 200) }))
        .filter(item => item.input !== '' && item.expect !== '')
        .slice(0, 4)
      if (examples.length === 0) return toolFailure(id, 'kind=evidence 要给例子：examples 里每项写 input 和 expect。')
      const ambiguous = examples.map(ambiguousExampleOf).find(hit => hit !== null)
      if (ambiguous !== undefined && ambiguous !== null) return toolFailure(id, ambiguousExampleText(ambiguous))
      return toolOk(id, `已收到契约修改：[${outcomeId}] 改为要检查证明（${examples.length} 个例子）`, { ok: true, kind: 'contract', outcomeId })
    }
    if (args.kind === 'judgment') {
      const why = String(args.why ?? '').trim().slice(0, 300)
      if (why === '') return toolFailure(id, 'kind=judgment 需要写清 why。')
      return toolOk(id, `已收到契约修改：[${outcomeId}] 改为人工判断`, { ok: true, kind: 'contract', outcomeId })
    }
    return toolFailure(id, 'kind 只能是 evidence 或 judgment。')
  }
  if (name === 'submit_plan') {
    const plan = args?.plan
    const crew = args?.crew
    if (plan === null || typeof plan !== 'object' || !Array.isArray(plan?.stages) || plan.stages.length === 0) {
      return toolFailure(id, '缺少 plan.stages：至少写一个阶段。')
    }
    if (!Array.isArray(crew?.executors) || crew.executors.length === 0) {
      return toolFailure(id, '缺少 crew.executors：至少写一位执行官。')
    }
    // 纯形状与契约校验当场拒绝：规划师在同一个回合里就能改，不用等平台回头再说。
    // 模型、厂商和“目标点名的文件有没有落进包”要看房间和引擎，仍由平台异步校验。
    const normalized = normalizeCrewProposal(args)
    if (normalized.error !== undefined) return toolFailure(id, normalized.error)
    return toolOk(id, '方案和队伍已提交，等平台校验。', { ok: true, kind: 'plan' })
  }
  if (name === 'claim_task') {
    const context = gateContextOf()
    if (context?.claim === undefined || context?.claim === null) {
      return toolFailure(id, '这一步不需要认领：规划和验收直接交判定或结果。')
    }
    const dispatchId = typeof context.claim.dispatchId === 'string' ? context.claim.dispatchId.trim() : ''
    const claimId = String(args.claimId ?? '').trim()
    if (dispatchId !== '' && claimId !== dispatchId) {
      return toolFailure(id, `claimId 对不上这一次派发；用 .crew/gate-context.json 里的 claim.dispatchId：${dispatchId}`)
    }
    const next = String(args.next ?? '').trim()
    if (next === '') return toolFailure(id, '缺少 next：写你打算做的下一步。')
    const raw = Array.isArray(args.files) ? args.files : []
    const files = [...new Set(raw.map(normalizeClaimFile)
      .filter(file => file !== '' && !file.startsWith('/') && !file.split('/').includes('..')))]
    if (files.length === 0) return toolFailure(id, '缺少 files：写你打算改的文件路径（相对仓库根）。')
    const allowed = new Set((Array.isArray(context.claim.files) ? context.claim.files : []).map(normalizeClaimFile))
    const outside = files.filter(file => !allowed.has(file))
    if (outside.length > 0) {
      return toolFailure(id, `这些文件不在这一步的范围内：${outside.join('、')}。先调用 lodge_gate_request_scope 申请，或改回允许的文件。`)
    }
    try {
      // .crew 可能被换成指到工作区外的软链；认领也只写进这个工作区。
      const dir = ensureDirInside(process.cwd(), join(process.cwd(), '.crew'))
      const file = join(dir, 'claim.json')
      rmSync(file, { force: true })
      writeFileSync(file, JSON.stringify({
        claimId: claimId === '' ? dispatchId : claimId,
        dispatchId: dispatchId === '' ? null : dispatchId,
        stage: context.stage,
        next: next.slice(0, 500),
        files,
        at: Date.now(),
      }))
    } catch (error) {
      return toolFailure(id, `认领没能落盘：${String(error?.message ?? error).slice(0, 200)}`)
    }
    return toolOk(id, `已认领第 ${Number(context.stage) + 1} 步：${next.slice(0, 80)}`, {
      ok: true,
      kind: 'claim',
      claimId: claimId === '' ? dispatchId : claimId,
      stage: context.stage,
      files,
    })
  }
  if (name === 'submit_work') {
    const summary = String(args.summary ?? '').trim()
    if (summary === '') return toolFailure(id, '缺少 summary：一句话写清这一步交回了什么。')
    const raw = Array.isArray(args.files) ? args.files : []
    const files = raw
      .map(item => (typeof item === 'string' ? item.trim() : ''))
      .filter(item => item !== '')
    if (files.length === 0 || files.length !== raw.length) {
      return toolFailure(id, '缺少 files：写清这次改动的文件路径（相对仓库根），一个也不能是空的。')
    }
    const claimed = Array.isArray(args.outcomes) ? args.outcomes.filter(item => typeof item === 'string' && item.trim() !== '') : []
    if (Array.isArray(args.checks) && args.checks.length > 0) {
      return toolFailure(id, '不再单独提交 checks：把命令写进 submit_work 的 proof 字段——kind 写 "command"，entry 是一条重跑命令，steps 里每条写 run，并用 outcomes 标出它证明的契约要求 id。')
    }
    const proof = args.proof === undefined || args.proof === null ? null : normalizeProof(args.proof)
    if (args.proof !== undefined && args.proof !== null && proof === null) {
      return toolFailure(id, 'proof 格式不对：kind 写 "command"，entry 写一条能重跑的命令，steps 可写 [{run, outcomes}]；其他类型写 kind 和一句 summary。')
    }
    // 结构规则在交回这一秒就判：读 VCS 状态、引用私有目录的证明，不用等平台跑一遍再退回。
    if (proof !== null) {
      const problem = proofManifestProblem(proof)
      if (problem !== '') return toolFailure(id, `${problem}。换一条只看文件和行为的命令，再交回。`)
    }
    const context = gateContextOf()
    if (context?.claim !== undefined && context?.claim !== null) {
      const claim = readClaim()
      if (claim === null || Number(claim.stage) !== Number(context.stage)) {
        return toolFailure(id, '先调用 lodge_gate_claim_task：next 写你打算做的下一步，files 写打算改的文件；认领之后才能 submit_work。')
      }
      const dispatchId = typeof context.claim.dispatchId === 'string' ? context.claim.dispatchId.trim() : ''
      const claimId = String(args.claimId ?? '').trim()
      if (dispatchId !== '' && (claimId === '' || claimId !== dispatchId || claim.claimId !== dispatchId)) {
        return toolFailure(id, `submit_work 要带上这一次派发的 claimId：${dispatchId}`)
      }
    }
    const offline = offlineVisualIssuesOf(files)
    if (offline.length > 0) {
      return toolFailure(id, [
        '视觉交付要能离线打开，这次还引用了外部资源：',
        ...offline.map(item => `- ${item.file}：${item.remote.join('、')}`),
        '把样式、字体和图片放进工作区（本地文件或 data: 内联），改完再交回。',
      ].join('\n'))
    }
    return toolOk(id, [
      `已交回：${summary.slice(0, 80)}${claimed.length === 0 ? '' : `（认领 ${claimed.length} 条要求）`}`,
      ...(proof === null || proofSupported(proof)
        ? []
        : [`证明类型 ${proof.kind} 平台不执行，会交给验收员或人判断。`]),
    ].join(' '), {
      ok: true,
      kind: 'work',
      claimId: String(args.claimId ?? '').trim() || null,
      ...(proof === null ? {} : { proof, proofSupported: proofSupported(proof) }),
    })
  }
  // 扩包申请：只收形状；放不放行由平台看“是不是别人的包”再定。
  if (name === 'request_scope') {
    const path = String(args.path ?? '').trim()
    if (path === '') return toolFailure(id, '缺少 path：写要改的文件路径（相对仓库根）。')
    if (path.startsWith('/') || path.includes('..')) return toolFailure(id, 'path 要写仓库里的相对路径，不能是绝对路径或带 ..。')
    const why = String(args.why ?? '').trim().slice(0, 200)
    return toolOk(id, `已申请：${path.slice(0, 120)}${why === '' ? '' : `（${why}）`}。平台会放行不属于别人的文件；先改再申请会被当场停下。`, { ok: true, kind: 'scope', path: path.slice(0, 200), why })
  }
  // 只有判定/决定/退回/停止这些动作需要理由；渲染和比较不需要，别被这条闸挡住。
  const reasonTools = new Set(['submit_verdict', 'submit_decision', 'rewind_stage', 'stop_round', 'ask_decision'])
  const needsReason = reasonTools.has(name)
  const reason = needsReason ? String(args.reason ?? args.note ?? '').trim() : ''
  if (needsReason && reason === '') return toolFailure(id, '缺少 reason：请用一句话说明判定依据。')
  if (name === 'submit_verdict') {
    const reviewContext = gateContextOf()
    if (reviewContext !== null && reviewContext.review !== true) {
      return toolFailure(id, '这一步不是验收回合；判定只能在复核里提交。')
    }
    // 判定规则只有一份（shared/judgment.js）：工具收下的，业务也一定收下。
    // 这里只多做一件工具特有的事：按 .crew/gate-context.json 核对契约要求有没有被覆盖。
    const error = verdictInputError(args)
    if (error !== null) return toolFailure(id, error)
    const decision = verdictDecisionOf(args.decision)
    const outsideDiff = typeof args.outsideDiff === 'string' ? args.outsideDiff.trim() : ''
    if (decision === 'PASS') {
      const raw = Array.isArray(args.coverage) ? args.coverage : []
      const context = gateContextOf()
      if (context !== null) {
        const missing = missingRequirementsOf(context, raw)
        if (missing.length > 0) {
          return toolFailure(id, [
            '覆盖表还差这几条契约要求（clauseId 或要求原文原样写进 coverage.item）：',
            ...missing.map(item => `- [${item.id}] ${item.statement}`),
          ].join('\n'))
        }
      }
    }
    const findings = Array.isArray(args.findings) ? args.findings.slice(0, 10) : []
    const protectedFiles = Array.isArray(args.protectedFiles)
      ? args.protectedFiles
        .filter(item => typeof item === 'string' && item.trim() !== '')
        .map(item => item.trim().replaceAll('\\', '/').replace(/^\.\//, ''))
      : []
    return toolOk(id, `已收到验收判定：${decision === 'PASS' ? '通过' : '不通过'}`, {
      ok: true,
      decision,
      reason,
      findings,
      outsideDiff,
      protectedFiles,
    })
  }
  if (name === 'submit_decision') {
    const decision = plannerDecision(args.decision)
    if (decision === null) return toolFailure(id, 'decision 只能是 rework 或 human。')
    const options = Array.isArray(args.options)
      ? args.options.slice(0, 3).filter(item => (
        item !== null &&
        typeof item === 'object' &&
        typeof item.title === 'string' &&
        item.title.trim() !== '' &&
        (item.action === 'accept' || item.action === 'rework')
      ))
      : []
    return toolOk(id, `已收到规划决定：${decision}`, {
      ok: true,
      decision,
      reason,
      actionRequired: typeof args.actionRequired === 'string' ? args.actionRequired : '',
      ...(options.length === 0 ? {} : { options }),
    })
  }
  if (name === 'ask_decision') {
    const result = normalizeAskDecision({ input: args })
    if (result.error !== undefined) return toolFailure(id, result.error)
    return toolOk(id, '决策卡已提交，等用户选择。', { ok: true, decision: result.decision })
  }
  if (name === 'rewind_stage') {
    const stage = Number(args.stage)
    if (!Number.isInteger(stage) || stage < 1) return toolFailure(id, 'stage 必须是从 1 开始的步骤号。')
    return toolOk(id, `已收到退回请求：第 ${stage} 步`, {
      ok: true,
      stage,
      note: reason,
    })
  }
  if (name === 'stop_round') {
    const why = String(args.reason ?? '').trim()
    if (why === '') return toolFailure(id, '写一句为什么停。')
    return toolOk(id, '已收到停止请求。', { ok: true, reason: why })
  }
  if (name === 'render_image') {
    const source = workspacePathOf(args.source, { mustExist: true })
    if (source === null) return toolFailure(id, 'source 要是工作区里存在的文件，写相对路径。')
    const ext = extname(source).toLowerCase()
    if (!['.svg', '.html', '.htm'].includes(ext)) {
      return toolFailure(id, 'render_image 只支持 .svg / .html / .htm。')
    }
    const timeoutMs = Number.isInteger(args.timeoutMs)
      ? Math.min(120_000, Math.max(1_000, args.timeoutMs))
      : 120_000
    const width = Number.isInteger(args.width) ? Math.min(3840, Math.max(1, args.width)) : null
    const height = Number.isInteger(args.height) ? Math.min(3840, Math.max(1, args.height)) : null
    const scale = typeof args.scale === 'number' && args.scale >= 1 && args.scale <= 3 ? args.scale : null
    const background = typeof args.background === 'string' && args.background.trim() !== ''
      ? args.background.trim().slice(0, 20)
      : null
    const clip = Array.isArray(args.clip) && args.clip.length === 4 && args.clip.every(Number.isInteger)
      ? args.clip
      : null
    if (args.clip !== undefined && clip === null) return toolFailure(id, 'clip 要写成 [x, y, w, h] 四个整数。')
    const stem = basename(source, ext)
    const outValue = typeof args.out === 'string' && args.out.trim() !== ''
      ? args.out.trim()
      : join('.lodge', 'preview', `${stem}.png`)
    const out = workspacePathOf(outValue)
    if (out === null) return toolFailure(id, 'out 要在工作区里，写相对路径。')
    try {
      ensureDirInside(process.cwd(), dirname(out))
    } catch {
      return toolFailure(id, '输出目录不在工作区里。')
    }
    if (ext === '.svg') {
      const argv = [source, out]
      if (width !== null) argv.push('--width', String(width))
      if (height !== null) argv.push('--height', String(height))
      if (scale !== null) argv.push('--scale', String(scale))
      if (background !== null) argv.push('--background', background)
      if (clip !== null) argv.push('--clip', clip.join(','))
      argv.push('--json')
      // 输出位可能是成员换过的软链：先移除链接本身，再让基座写新文件。
      try { rmSync(out, { force: true }) } catch {}
      const sandboxed = sandboxRender(argv, timeoutMs)
      if (sandboxed === null) {
        // 工作区里的渲染器是成员可改的副本：不经过后台的受限执行，平台不直接跑它。
        return toolFailure(id, '后台服务的受限执行不可用，暂时渲染不了；先确认后台服务在运行。')
      }
      if (sandboxed.error !== undefined) return toolFailure(id, `渲染失败：${sandboxed.error}`)
      const facts = sandboxed.facts
      if (facts?.ok !== true) return toolFailure(id, '渲染没有返回结果')
      const relativeOut = relative(process.cwd(), out)
      return toolOk(id, `渲染好了：${relativeOut}`, {
        ...facts,
        kind: 'image',
        out: relativeOut,
      })
    }
    const baseUrl = memberEnvOf().LODGE_BASE_URL
    if (typeof baseUrl !== 'string' || baseUrl === '') {
      return toolFailure(id, '这台机器没有声明基座地址，HTML 渲染不了。')
    }
    // 多文件设计稿由基座先内联本地资源；页面仍从 data: 打开，不出网。
    // 输出位可能是成员换过的软链：先移除链接本身，再让基座写新文件。
    try { rmSync(out, { force: true }) } catch {}
    const payload = {
      file: source,
      out,
      roots: [process.cwd()],
      timeoutMs,
      bundle: true,
      ...(width === null ? {} : { width }),
      ...(height === null ? {} : { height }),
      ...(scale === null ? {} : { scale }),
      ...(background === null ? {} : { background }),
      ...(clip === null ? {} : { clip }),
    }
    const captured = postCapture(baseUrl, payload, timeoutMs)
    if (captured.status === 0) return toolFailure(id, `渲染失败：${captured.error ?? '基座连不上'}`)
    if (captured.status !== 200) return toolFailure(id, `渲染失败：${tailOf(captured.body)}`)
    const facts = parseFacts(captured.body)
    if (facts === null || facts.out === null || facts.out === undefined) {
      return toolFailure(id, `渲染没有产出图：${facts?.reason ?? '未知原因'}`)
    }
    const relativeOut = relative(process.cwd(), facts.out)
    return toolOk(id, `渲染好了：${relativeOut}`, {
      ...facts,
      kind: 'image',
      out: relativeOut,
    })
  }
  if (name === 'compare_images') {
    const a = workspacePathOf(args.a, { mustExist: true })
    const b = workspacePathOf(args.b, { mustExist: true })
    if (a === null || b === null) return toolFailure(id, 'a 和 b 都要是工作区里存在的 PNG，写相对路径。')
    const outValue = typeof args.out === 'string' && args.out.trim() !== '' ? args.out.trim() : null
    const out = outValue === null ? null : workspacePathOf(outValue)
    if (outValue !== null && out === null) return toolFailure(id, 'out 要在工作区里，写相对路径。')
    if (out !== null) {
      try {
        ensureDirInside(process.cwd(), dirname(out))
      } catch {
        return toolFailure(id, '差异图目录不在工作区里。')
      }
    }
    const threshold = Number.isInteger(args.threshold) ? Math.min(255, Math.max(0, args.threshold)) : 0
    const argv = ['compare', a, b, '--threshold', String(threshold)]
    if (out !== null) argv.push('--out', out)
    argv.push('--json')
    if (out !== null) {
      try { rmSync(out, { force: true }) } catch {}
    }
    const sandboxed = sandboxRender(argv, 120_000)
    if (sandboxed === null) {
      return toolFailure(id, '后台服务的受限执行不可用，暂时比较不了；先确认后台服务在运行。')
    }
    if (sandboxed.error !== undefined) return toolFailure(id, `比较失败：${sandboxed.error}`)
    const facts = sandboxed.facts
    if (facts?.ok !== true) return toolFailure(id, '比较没有返回结果')
    return toolOk(
      id,
      `比较完成：${facts.changed}/${facts.total} 个像素不同（${(facts.ratio * 100).toFixed(2)}%）。`,
      { ...facts, ...(out === null ? {} : { out: relative(process.cwd(), out) }) },
    )
  }
  return toolFailure(id, `未知工具：${name}`)
}

export const handleMessage = message => {
  if (message === null || typeof message !== 'object' || message.jsonrpc !== '2.0') return null
  const method = typeof message.method === 'string' ? message.method : ''
  const id = message.id
  if (method === 'notifications/initialized') return null
  if (id === undefined && method.startsWith('notifications/')) return null
  if (method === 'initialize') {
    const version = typeof message.params?.protocolVersion === 'string' && message.params.protocolVersion !== ''
      ? message.params.protocolVersion
      : '2024-11-05'
    return reply(id, {
      protocolVersion: version,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'lodge-gate', version: '0.1.0' },
    })
  }
  if (method === 'ping') return reply(id, {})
  if (method === 'tools/list') {
    // 工具面就是能力面：这一回合没有渲染能力，就不把渲染工具摆给引擎。
    const context = gateContextOf()
    const env = memberEnvOf()
    const bin = typeof env.LODGE_RENDER_BIN === 'string' ? env.LODGE_RENDER_BIN : ''
    const availability = renderToolAvailabilityOf(context?.environment?.capabilities, {
      hasBin: bin !== '' && existsSync(bin),
      hasBase: typeof env.LODGE_BASE_URL === 'string' && env.LODGE_BASE_URL !== '',
    })
    const tools = GATE_TOOLS.filter(tool => (
      tool.name === 'render_image'
        ? availability.renderImage
        : tool.name === 'compare_images'
          ? availability.compareImages
          : true
    ))
    return reply(id, { tools })
  }
  if (method === 'tools/call') {
    const response = callTool(id, message.params)
    const result = response?.result
    // 基座的 toolDetailPreview 按节点裁剪活动里的 input；回执只带一个 id，完整入参落临时文件。
    if (result?.structuredContent?.ok === true) {
      try {
        const args = message.params?.arguments ?? message.params?.input ?? {}
        // 提交号只是这一次调用的标记：全量入参由基座随回合回执带回，这里不再落文件。
        result.structuredContent = { ...result.structuredContent, submissionId: randomUUID() }
      } catch {
        return toolFailure(id, '平台没接住这次提交，再试一次。')
      }
    }
    return response
  }
  if (method === 'resources/list') return reply(id, { resources: [] })
  if (method === 'prompts/list') return reply(id, { prompts: [] })
  if (method === 'logging/setLevel') return reply(id, {})
  return id === undefined ? null : failure(id, -32601, `Method not found: ${method}`)
}

const main = () => {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  lines.on('line', line => {
    const text = line.trim()
    if (text === '') return
    let message
    try {
      message = JSON.parse(text)
    } catch {
      return
    }
    const response = handleMessage(message)
    if (response !== null) process.stdout.write(`${JSON.stringify(response)}\n`)
  })
}

const isMain = (() => {
  if (typeof process.argv[1] !== 'string' || process.argv[1] === '') return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

if (isMain) main()
