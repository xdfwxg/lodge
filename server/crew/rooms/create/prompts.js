import { handoffBriefGoalText } from '../../../../shared/handoff-brief.js'

const briefSection = handoffBrief => {
  const text = handoffBriefGoalText(handoffBrief)
  return text === '' ? '' : `\n交接简报：\n${text}`
}

// 只列引擎：模型是每台引擎自己的身体，它自己知道用哪个；规划师不需要、也不该写。
export const engineOptionsLine = engines => {
  const list = (Array.isArray(engines) ? engines : [])
    .filter(item => item?.available !== false)
    .map(item => item.id)
  if (list.length === 0) return ''
  return `可用引擎（engine）：${list.join('、')}。engine 只填这些名字之一；模型不用写，由引擎自己决定。`
}

// 同一个文件夹里已交付的合同：同类任务可以沿用条款、例子和边界，不必从零再写。
const priorContractsSection = priorContracts => {
  const list = (Array.isArray(priorContracts) ? priorContracts : [])
    .filter(entry => entry?.contract !== null && entry?.contract !== undefined)
    .slice(0, 2)
  if (list.length === 0) return []
  return [
    '这个文件夹里已经交付过的合同（同类任务可以沿用；目标不同就忽略，别照抄）：',
    ...list.flatMap(entry => {
      const contract = entry.contract
      const outcomes = Array.isArray(contract.outcomes) ? contract.outcomes.slice(0, 6) : []
      return [
        `- 上次目标：${entry.goal ?? ''}${Number.isInteger(contract.revision) ? `（合同第 ${contract.revision} 版）` : ''}`,
        ...outcomes.map(outcome => {
          const examples = Array.isArray(outcome.acceptance?.examples) ? outcome.acceptance.examples.slice(0, 4) : []
          const exampleText = examples.map(example => `${example.input} → ${example.expect}`).join('；')
          return `  - [${outcome.id}] ${outcome.statement}（看到：${outcome.observable}${exampleText === '' ? '' : `；例子：${exampleText}`}）`
        }),
        ...(Array.isArray(contract.boundaries) && contract.boundaries.length > 0
          ? [`  边界：${contract.boundaries.join('、')}`]
          : []),
      ]
    }),
    '同类任务优先沿用这些条款、例子和边界，只改目标真正不同的部分；目标不同就不要硬套。',
  ]
}

export const alignmentPrompt = (goal, handoffBrief = null, engines = [], suite = [], priorContracts = []) => [
  `目标：${goal}${briefSection(handoffBrief)}`,
  engineOptionsLine(engines),
  // 项目套件是上一轮真正绑定改动的检查；已经在当前版本上跑过，先看结果再决定沿用。
  ...(Array.isArray(suite) && suite.length > 0
    ? [
      '这个项目已经验证过的检查（已经在当前版本上跑过；目标没要改它们就保留）：',
      ...suite.slice(0, 10).map(item => {
        const label = item.status === 'passed' ? '通过'
          : item.status === 'failed' ? '没通过'
            : item.status === 'timeout' ? '超时'
              : item.status === 'error' ? '跑不起来'
                : ''
        const examples = Array.isArray(item.examples) && item.examples.length > 0
          ? `（例子：${item.examples.map(example => `${example.input} → ${example.expect}`).join('；')}）`
          : ''
        return `- ${label === '' ? '' : `${label} · `}${item.command}${item.statement === '' ? '' : ` — ${item.statement}`}${examples}`
      }),
    ]
    : []),
  ...priorContractsSection(priorContracts),
  '如果目标里有一个只有用户能拍板、且会改变结果的分叉，先调用 lodge_gate_ask_decision 提交决策卡（2–3 条路 + 推荐）；这一回合不要写计划、不要派活、不要 @ 任何人。没有这种分叉再往下走。',
  '你的工作目录就是这次任务的仓库副本，等同仓库根；按它工作，不要问仓库根在哪，也不要因为目录看起来空就停下来。',
  '没有分叉就调用 lodge_gate_submit_plan 提交契约、方案和队伍：契约先写清 1–6 条可观察结果（id、要求、看到什么算做到）以及边界、非目标、关键假设；每个阶段写清交付物（做完会得到什么）、clauseIds（引用契约 id，所有 outcome 都要分配到阶段）、工作包（标题/文件/负责的 clauseIds，每条阶段要求都要落到一个包；包里的文件是这一步**产出**的，只读的输入——原图、检查脚本、数据——写进 plan.inputs，系统不从文字里猜哪是输入）、执行官们（含 engine；不用写模型）。每条可观察结果都写 acceptance：能亲眼看到的用 { kind: "evidence", examples: [{ input, expect }, …] }——1 到 4 条，一条走正常路径、其余挑边界（空串、标点、全角、下划线、大小写混合）。input 写用户会做的操作或在哪看，expect 写应当看到的结果；例子是期望不是命令，平台不执行它，验收员对照执行官交回的实际输出判。可执行的检查由执行官在 lodge_gate_submit_work 的 proof 字段交回，你不用猜；证明不写进工作包，也不是工作区文件，不要把它写进包，也不要为它单开一步。只能人判断的用 { kind: "judgment", why }。done 由契约自动派生，不要再写一份。',
  '行为要变的步骤默认 behavior 是 change：交付的证明必须能在改动前的版本上失败；重构或保持行为不变的步骤写 behavior: preserve。',
  '你负责拆解：顺序、依赖、并行、风险、每一步交付什么，以及每条结果怎么算做到。不写实现步骤，也不猜代码里的命令；能亲眼看到的给一个例子，命令由执行官交回时给，平台验它绑不绑这次改动。',
  '队伍规则：你只写执行官（只写 engine，不写模型），engine 只从上面列出的引擎里选；验收员由平台按阶段结构开——普通步骤一位，高风险步骤（并行工作包，或改到依赖清单、锁文件、CI/配置、.env）两位，优先和执行官不同厂商，你不用写，也不用替它选模型；同一阶段的工作包文件不能重叠；有几块独立工作包就开几位执行官（最多 3）；两个包改同一批文件、或互相依赖，就并成一个包、一位执行官；给代码写的测试和那份代码是同一个包（写测试的人要对着实现写）；工作区不能合并时只开一位。这些组队规则是你要自己满足的：方案不合规就自己改一版再提交，不要拿包怎么拆、要几位执行官去问用户。',
  '先在回复里用两三句人话说清为什么这么拆、这次不做什么；不要复述目标，不要贴 JSON。',
  '这一回合只提交方案和队伍：不要 @ 任何人，不要自己派活；平台会校验、开通成员并开始第一步。',
].filter(Boolean).join('\n')

export const directPrompt = (goal, singleMember, handoffBrief = null, engines = []) => [
  `目标：${goal}${briefSection(handoffBrief)}`,
  engineOptionsLine(engines),
  '口径可能影响结果时，先用一句话把你采用的口径写死；不要停下来问用户，也不要 @ 用户。',
  singleMember
    ? '这是单人房间：直接在当前工作区完成，不要等人对齐。'
    : '这个房间没有单独的规划师：直接在当前工作区完成，不要等人对齐。',
].join('\n')
