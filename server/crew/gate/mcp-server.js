#!/usr/bin/env node
import { existsSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { renderToolAvailabilityOf } from '../capability-envelope.js'
import { CONTRACT_COVERS_RULE, CONTRACT_EXAMPLE_RULE, MAX_EXAMPLE_FIELD } from '../../../shared/contract.js'
import { TOOL_RUNNERS } from './tool-registry.js'
import { createToolEnv, readGateContext, readMemberEnv } from './tool-env.js'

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
    description: `提交这一轮的目标契约、方案和队伍：契约写清可观察结果、边界、非目标和假设；每个阶段写清交付物和工作包。crew.executors 是本轮执行官名单，每位写唯一 id 和 engine（name 可以留空，默认用角色名“执行官”；模型由引擎自己决定，不要写）；默认一步一个包、一位执行官；只有各块真正独立、并行明显更快时才拆多个工作包。每个工作包的 executor 填名单里某位执行官的 id，同一阶段并行工作包分给不同执行官，顺序阶段可以复用同一位或换一位，名单里每位执行官都要分到至少一个包。每个工作包写清它负责的 clauseIds，阶段里的每条契约要求都要落到一个包。每条可观察结果写 covers（填目标句子 id，如 g1、g2，或原句）：${CONTRACT_COVERS_RULE}一个 cover 只填连续的一段；跨过中间内容就拆成多条。有先后依赖的要求写 dependsOn（只填更早步骤的契约 id）；依赖是给下一棒的上下文，平台按步骤顺序执行，不会因此多开一层调度。目标里每一句都要有着落：被某条要求的 covers 引用，或写进 nonGoals 并说明这次不做。每条可观察结果写 acceptance：能亲眼看到的用 {kind:"evidence", examples:[{input, expect}, …]}——1 到 4 条：一条正常路径、其余挑边界。input 写用户会做的操作或在哪看，expect 写应当看到的结果；例子是期望不是命令，平台不执行它，验收员对照执行官交回的实际输出判。每条 acceptance 再写 visual：这个结果本身是一张图、或必须在渲染结果上判断时写 true，文字或检查就够时写 false。视觉分工写死：图的客观事实（渲染成立、非空白、尺寸/格式）用 {kind:"evidence", visual:true}，平台做客观检查，验收员按例子核对交付的实际输出；画面内容或美感（完整、像不像、风格）必须用 {kind:"judgment", visual:true, why}，交付后由人看，验收员不替你签这个字。只读输入里需要看图的，写进 plan.visualInputs，并且必须同时写进 plan.inputs。这里只处理图片/渲染图，不处理视频。${CONTRACT_EXAMPLE_RULE}检查命令由执行官在 lodge_gate_submit_work 的 proof 字段交回时给；只能人判断的用 {kind:"judgment", why}。你不用猜代码里的命令。工作包只写这一步产出的文件；只读的文件写进 plan.inputs，别把输入当成要交付的文件。证明不写进工作包，也不是工作区文件；执行官交回时通过 proof 字段提交。验收员不用写：平台按风险开（普通一位，改到受保护文件等高风险时两位，优先不同厂商）。调用后不用再把 JSON 写进回复；平台会校验并开通成员。`,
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
                        executor: { type: 'string', minLength: 1, maxLength: 40, description: '做这个工作包的执行官 id（crew.executors 里的 id）。' },
                      },
                      required: ['title', 'files', 'clauseIds', 'executor'],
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
                  id: { type: 'string', minLength: 1, maxLength: 40, description: '执行官的唯一 id；工作包的 executor 引用它。' },
                  name: { type: 'string', maxLength: 32 },
                  engine: { type: 'string', maxLength: 80 },
                },
                required: ['id', 'engine'],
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
const toolFailure = (id, text) => reply(id, { content: [{ type: 'text', text }], isError: true })
const toolOk = (id, text, structuredContent) => reply(id, {
  content: [{ type: 'text', text }],
  structuredContent,
})

const callTool = (id, params) => {
  const name = typeof params?.name === 'string' ? params.name : ''
  const args = params?.arguments ?? params?.input ?? {}
  const tool = TOOL_RUNNERS.get(name)
  if (tool === undefined) return toolFailure(id, `未知工具：${name}`)
  // 判定/决定/退回/停止要理由；渲染和比较不需要，别被这条闸挡住。
  const reason = tool.needsReason === true ? String(args.reason ?? args.note ?? '').trim() : ''
  if (tool.needsReason === true && reason === '') {
    return toolFailure(id, '缺少 reason：请用一句话说明判定依据。')
  }
  const outcome = tool.run({ args, reason, env: createToolEnv() })
  return outcome.ok === true
    ? toolOk(id, outcome.text, outcome.structured)
    : toolFailure(id, outcome.text)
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
    const context = readGateContext()
    const env = readMemberEnv()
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
