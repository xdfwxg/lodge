#!/usr/bin/env node
import { realpathSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { normalizeAskDecision } from '../../../shared/decision.js'
import { verdictDecisionOf, verdictInputError } from '../../../shared/judgment.js'
import { MAX_EXAMPLE_FIELD, clauseIdOf, coverageTextMatches } from '../../../shared/contract.js'
import { normalizeCrewProposal } from '../../../shared/crew-proposal.js'
import { MAX_CHECK_COMMAND } from '../../../shared/gate.js'
import { commandSyntaxErrorOf } from '../checks/command-syntax.js'
import { randomUUID } from 'node:crypto'

// 房间内置的判定工具：只接结构化字段，不碰文件、网络或外部服务。
// Lodge 从回合活动里读取工具入参，因此这里只负责校验并回执。
// 复核上下文由 Lodge 写在验收员自己的副本里（.crew/gate-context.json）：这一阶段要覆盖的契约要求。
// 有了它，覆盖表写错 clauseId 能在同一个回合里被当场退回，不用等回合结束、房间再起一回合。
const gateContextOf = () => {
  try {
    const file = join(process.cwd(), '.crew', 'gate-context.json')
    if (!existsSync(file)) return null
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(parsed?.requirements) ? parsed : null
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

// 通过时必须逐条写清这条要求对应哪份亲手核对的证据；空覆盖表不算通过。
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
    decision: { type: 'string', enum: ['pass', 'fail'] },
    evidence: { type: 'string', maxLength: 500, description: '你依据什么判断；写清看到的结果或读到的内容。' },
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

// 平台给了渲染图时，验收员必须引用像素检查的数字；看不到图就如实写 seen:false。
const VISUAL_SCHEMA = {
  type: 'object',
  properties: {
    seen: { type: 'boolean' },
    colors: { type: 'integer', minimum: 0 },
    contrast: { type: 'integer', minimum: 0 },
  },
  required: ['seen'],
  additionalProperties: false,
}

export const GATE_TOOLS = Object.freeze([
  {
    name: 'submit_verdict',
    description: '提交这一步的验收判定：通过 或 不通过。你的职责只有两件事：检查有没有覆盖目标；契约里只能人判断的要求成不成立。平台的验收检查会先跑一遍；任何一条没跑绿，判通过会被改判退回。通过必须带 coverage（逐条写要求和你核对的证据），并在 judgments 里逐条判断契约里只能人判断的要求和有例子的要求（pass/fail + 证据；例子写你亲手跑出来的结果）；检查覆盖不到的要求写进 coverageGaps，有覆盖缺口不能判通过。不通过必须落在契约检查/例子在交付上没通过、judgments 的 fail，或 coverageGaps（契约漏了行为）上；只凭“我看代码不对”的退回无效。调用后不用再把 JSON 写进回复。',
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
          description: '只能人判断的要求，以及契约给了例子的要求：逐条写 pass/fail 和证据（例子写你亲手跑出来的结果）；通过时这些必须全部 pass。',
        },
        coverageGaps: {
          type: 'array',
          maxItems: 6,
          items: COVERAGE_GAP_SCHEMA,
          description: '检查覆盖不到的要求：写清哪条要求、为什么现有检查盯不住它。有缺口不能判通过。',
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
        actionRequired: { type: 'string', maxLength: 1000 },
        visual: VISUAL_SCHEMA,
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
    description: '交回这一步的结果：一句摘要 + 这次改动的文件清单（相对仓库根）+ 你做到的契约要求 id + 每条 evidence 要求的一条检查命令。平台以这次提交为准，不用回复里的文字当结果；没有调用它，这一回合就不算交回。交付物没齐、被卡住时不要调用，直接在回复里说明卡在哪。',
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
        checks: {
          type: 'array',
          maxItems: 50,
          description: '每条 evidence 要求一条命令：在改动前会失败、在交付上通过。交回时平台先在你现在的交付上跑一遍：红的当场退回，不会等复核；起点那一次由平台在隔离副本里跑，起点也绿、或把实现退回后仍绿的不算检查。命令要真的跑得起来：用你亲手跑过的命令和它原样打印的输出，不要编造选项。要表达「这条命令必须失败」，写成 `cmd || echo failed`，期望是 `failed`。',
          items: {
            type: 'object',
            properties: {
              outcomeId: { type: 'string', minLength: 1, maxLength: 40 },
              // 一条检查命令要能写完一次像素级比对；300 字会逼执行官把检查拆成脚本，
              // 或者干脆不认领（真房：c3 就因为命令太长交不回来）。
              command: { type: 'string', minLength: 1, maxLength: MAX_CHECK_COMMAND },
            },
            required: ['outcomeId', 'command'],
            additionalProperties: false,
          },
        },
      },
      required: ['summary', 'files'],
      additionalProperties: false,
    },
  },
  {
    name: 'submit_plan',
    description: '提交这一轮的目标契约、方案和队伍：契约写清可观察结果、边界、非目标和假设；每个阶段写清交付物、工作包和执行官（含 engine/model）。每个工作包写清它负责的 clauseIds，阶段里的每条契约要求都要落到一个包。每条可观察结果写 acceptance：能亲眼看到的用 {kind:"evidence", examples:[{input, expect}, …]}——1 到 4 条：一条正常路径、其余挑边界，平台在交付副本里逐条跑、把输出和 expect 比（expect 是命令打出来的整段 stdout；命令会打印绝对路径、时间、临时目录这种每次都变的内容时，把 input 改成只打印稳定部分，例如 `cmd >/dev/null; echo exit=$?`，不要写“包含”或一句描述）；执行官照它写检查（检查命令仍由执行官交回时给）；只能人判断的用 {kind:"judgment", why}。你不用猜代码里的命令。工作包只写这一步产出的文件；只读的文件写进 plan.inputs，别把输入当成要交付的文件。验收员不用写：平台按阶段结构开（普通一位，并行或受保护文件两位，优先不同厂商）。调用后不用再把 JSON 写进回复；平台会校验并开通成员。',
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
                  acceptance: {
                    type: 'object',
                    properties: {
                      kind: { type: 'string', enum: ['evidence', 'judgment'] },
                      why: { type: 'string', maxLength: 300 },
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
                required: ['statement', 'observable'],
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
                  model: { type: 'string', maxLength: 160 },
                },
                required: ['engine', 'model'],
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
    name: 'adjust_member_model',
    description: '给房间里的某位成员换模型：只换 engine/model，不改成员、不改提示词。用于登录失效、额度用完或选错模型。',
    inputSchema: {
      type: 'object',
      properties: {
        member: { type: 'string', maxLength: 64 },
        engine: { type: 'string', maxLength: 80 },
        model: { type: 'string', maxLength: 160 },
        why: { type: 'string', maxLength: 300 },
      },
      required: ['member', 'engine', 'model'],
      additionalProperties: false,
    },
  },
  {
    name: 'amend_acceptance',
    description: '验收员指出某条要求既没被检查盯住、也不该交给人时，用它改这条要求的验收方式：能亲眼看到就写 evidence 并给一组 examples（每项 input 和 expect，平台逐条跑；一条正常路径、几条边界），只能人判就写 judgment 并写清理由。expect 是命令在这份交付的干净副本里打出来的整段 stdout：命令打印绝对路径、时间、临时目录这种每次都变的内容时，把 input 改成只打印稳定部分（例如 `cmd >/dev/null; echo exit=$?`），不要写“包含”或一句描述。平台会按新要求重新复核；不要改实现。',
    inputSchema: {
      type: 'object',
      properties: {
        outcomeId: { type: 'string', maxLength: 40, description: '要改的契约要求 id。' },
        kind: { type: 'string', enum: ['evidence', 'judgment'] },
        why: { type: 'string', maxLength: 300, description: 'kind=judgment 时写清为什么机器判不了。' },
        examples: {
          type: 'array',
          minItems: 1,
          maxItems: 4,
          description: 'kind=evidence 时的例子组：每项 input（能原样重跑的命令）和 expect（应得的输出）。',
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
    description: '遇到会改变结果、且你无法从目标推断用户偏好的关键分叉时，用它给用户一张决策卡：2–3 条具体路径，每条写清选完会发生什么，再推荐一条。这是建议：由人做选择，暂停、恢复和能不能现在出卡由系统决定。不要用聊天提问代替这张卡；不影响结果的细节自己写死继续。',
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
        reason: { type: 'string', maxLength: 2000 },
      },
      required: ['question', 'options', 'recommended', 'reason'],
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
const EXAMPLE_TIMEOUT_MS = 20_000
const EXAMPLE_LIMIT = 200
const EXAMPLE_RUN_LIMIT = 8
const normalizedExampleOutput = value => String(value ?? '').replace(/\r\n/g, '\n').trim()

const contractExampleCheck = claimedIds => {
  const context = gateContextOf()
  if (context === null) return { ran: 0, mismatches: [] }
  const wanted = new Set(claimedIds)
  const mismatches = []
  let ran = 0
  for (const requirement of context.requirements) {
    const examples = Array.isArray(requirement?.examples) ? requirement.examples : []
    if (examples.length === 0) continue
    if (wanted.size > 0 && !wanted.has(requirement.id)) continue
    for (const example of examples) {
      if (ran >= EXAMPLE_RUN_LIMIT) return { ran, mismatches }
      const input = String(example?.input ?? '').trim()
      const expect = normalizedExampleOutput(example?.expect)
      if (input === '') continue
      ran += 1
      const result = spawnSync('sh', ['-c', input], {
        cwd: process.cwd(),
        timeout: EXAMPLE_TIMEOUT_MS,
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024,
      })
      if (result.error !== undefined || result.status === null) continue
      const actual = normalizedExampleOutput(result.stdout)
      if (actual === expect) continue
      mismatches.push({
        id: requirement.id,
        input,
        expect: expect.slice(0, EXAMPLE_LIMIT),
        actual: actual.slice(0, EXAMPLE_LIMIT),
      })
    }
  }
  return { ran, mismatches }
}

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
  if (name === 'adjust_member_model') {
    const member = String(args.member ?? '').trim()
    const engineId = String(args.engine ?? '').trim()
    const model = String(args.model ?? '').trim()
    if (member === '' || engineId === '' || model === '') return toolFailure(id, 'member、engine、model 都要填。')
    return toolOk(id, `已收到换模型请求：${member} → ${model}`, { ok: true, member, engine: engineId, model })
  }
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
    // 例子是平台以后要原样重跑的命令：shell 解析不了，等于写错了。当场退回，同一个回合里就能改。
    for (const outcome of normalized.proposal?.contract?.outcomes ?? []) {
      for (const example of outcome?.acceptance?.examples ?? []) {
        const error = commandSyntaxErrorOf(example?.input)
        if (error !== '') {
          return toolFailure(id, `契约里这条例子写错了：「${example.input}」—— shell 说：${error}。例子是平台要原样重跑的命令，引号、括号要配平；改对再提交。`)
        }
      }
    }
    return toolOk(id, '方案和队伍已提交，等平台校验。', { ok: true, kind: 'plan' })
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
    const checks = Array.isArray(args.checks) ? args.checks : []
    // 平台会在交付副本里原样跑这些命令；shell 解析不了的那条永远跑不出结果，只会白退一轮。
    for (const item of checks) {
      const command = typeof item?.command === 'string' ? item.command.trim() : ''
      // 平台存下的是这条命令本身；截断后再跑等于换了一条命令。超长就当场拒，并告诉它怎么变短。
      if (command.length > MAX_CHECK_COMMAND) {
        return toolFailure(id, `这条检查太长（${command.length} 字，上限 ${MAX_CHECK_COMMAND}）：把逻辑写进仓库里的脚本（例如 tools/check.sh），检查只调用它。`)
      }
      const error = commandSyntaxErrorOf(command)
      if (error !== '') {
        return toolFailure(id, `这条检查命令写错了：「${command}」—— shell 说：${error}。平台跑不了它；引号、括号配平，改对再用同一条命令交回。`)
      }
    }
    // 检查要在起点红、在交付上绿。红的检查当场退：否则平台结束回合一跑红，只能整轮退回重做，
    // 而错的是命令本身（读不存在的字段、把期望写反），不是实现。真房连续两轮栽在这一步。
    for (const item of checks) {
      const command = typeof item?.command === 'string' ? item.command.trim() : ''
      const failure = checkOnDelivery(command)
      if (failure !== null) {
        return toolFailure(id, [
          `这条检查在你自己的交付上是红的：「${command}」—— 退出码 ${failure.exit}。`,
          failure.output === '' ? '（没有输出）' : `输出：${failure.output}`,
          '检查要在起点红、在交付上绿：先改到它能过再交回。',
          '如果命令本身写错了（读了不存在的字段、把条件写反），现在就改对；平台下一回合不会再猜它在测什么。',
        ].join('\n'))
      }
    }
    // 契约例子在这一份交付上先跑一遍：对不上通常说明输出和契约不一致，现在还能改。
    const exampleCheck = contractExampleCheck([...claimed.map(item => clauseIdOf(item)), ...checks.map(item => clauseIdOf(item?.outcomeId))])
    const exampleNote = exampleCheck.mismatches.length === 0
      ? (exampleCheck.ran === 0 ? '' : `；契约例子 ${exampleCheck.ran}/${exampleCheck.ran} 对上`)
      : [
        `；契约例子 ${exampleCheck.mismatches.length} 条对不上：`,
        ...exampleCheck.mismatches.slice(0, 3).map(item => (
          `- [${item.id}] ${item.input}\n  期望：${item.expect || '（空）'}\n  实际：${item.actual || '（没有输出）'}`
        )),
        '能改实现的话，现在就把输出改对（交回以最后一次为准）；命令每次打印绝对路径、时间、临时目录这类内容时，把它改成只打印稳定部分。',
        '如果例子本身写错了，不要为此改契约：照常交回，平台会把它交给规划师。',
      ].join('\n')
    return toolOk(id, `已交回：${summary.slice(0, 80)}${claimed.length === 0 ? '' : `（认领 ${claimed.length} 条要求）`}${checks.length === 0 ? '' : `（${checks.length} 条检查）`}${exampleNote}`, { ok: true, kind: 'work' })
  }
  // 扩包申请：只收形状；放不放行由平台看“是不是别人的包”再定。
  if (name === 'request_scope') {
    const path = String(args.path ?? '').trim()
    if (path === '') return toolFailure(id, '缺少 path：写要改的文件路径（相对仓库根）。')
    if (path.startsWith('/') || path.includes('..')) return toolFailure(id, 'path 要写仓库里的相对路径，不能是绝对路径或带 ..。')
    const why = String(args.why ?? '').trim().slice(0, 200)
    return toolOk(id, `已申请：${path.slice(0, 120)}${why === '' ? '' : `（${why}）`}。平台会放行不属于别人的文件；先改再申请会被当场停下。`, { ok: true, kind: 'scope', path: path.slice(0, 200), why })
  }
  const reason = String(args.reason ?? args.note ?? '').trim()
  if (reason === '') return toolFailure(id, '缺少 reason：请用一句话说明判定依据。')
  if (name === 'submit_verdict') {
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
    let visual
    if (args.visual !== undefined) {
      const raw = args.visual
      visual = {
        seen: raw.seen,
        ...(Number.isInteger(raw.colors) && raw.colors >= 0 ? { colors: raw.colors } : {}),
        ...(Number.isInteger(raw.contrast) && raw.contrast >= 0 ? { contrast: raw.contrast } : {}),
      }
    }
    return toolOk(id, `已收到验收判定：${decision === 'PASS' ? '通过' : '不通过'}`, {
      ok: true,
      decision,
      reason,
      findings,
      outsideDiff,
      protectedFiles,
      ...(visual === undefined ? {} : { visual }),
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
  if (method === 'tools/list') return reply(id, { tools: GATE_TOOLS })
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
