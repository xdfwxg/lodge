import { handoffBriefGoalText } from '../../../../shared/handoff-brief.js'
import { CONTRACT_COVERS_RULE, CONTRACT_EXAMPLE_RULE, goalWithSentenceIdsOf } from '../../../../shared/contract.js'

const briefSection = handoffBrief => {
  const text = handoffBriefGoalText(handoffBrief)
  return text === '' ? '' : `\n交接简报：\n${text}`
}

// 只列引擎：模型是每台引擎自己的身体，它自己知道用哪个；规划师不需要、也不该写。
// 看图能力是平台已经查过的事实：目标里有图时，规划师得知道该选谁，不能靠猜。
export const engineOptionsLine = engines => {
  const list = (Array.isArray(engines) ? engines : [])
    .filter(item => item?.available !== false)
    .map(item => {
      const images = item?.capabilities?.images
      const checked = item?.capabilities?.imagesChecked === true
      const vision = images === true ? '（能看图）' : (checked ? '（看不了图）' : '')
      return `${item.id}${vision}`
    })
  if (list.length === 0) return ''
  return `可用引擎（engine）：${list.join('、')}。engine 只填这些名字之一；模型不用写，由引擎自己决定。目标里有图时，选标了“能看图”的引擎。`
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

export const alignmentPrompt = (task = null) => {
  const pkg = task ?? {}
  const handoffBrief = pkg.planning?.handoffBrief ?? null
  const engines = pkg.planning?.engines ?? []
  const suite = pkg.planning?.checks ?? []
  const priorContracts = pkg.planning?.priorContracts ?? []
  return [
    `目标：${goalWithSentenceIdsOf(pkg.goal ?? '')}${briefSection(handoffBrief)}`,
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
    '你的工作目录就是仓库副本（等同仓库根）；不要问它在哪，也不要因为目录看起来空就停下来。',
    `没有分叉就调用 lodge_gate_submit_plan 提交契约、方案和队伍；字段、数量和格式按工具说明。契约写 1–6 条可观察结果，每条给 acceptance：能亲眼看到的写 evidence 和输入 → 输出例子（例子是期望，平台不执行），只能人判断的写 judgment 和理由；边界、非目标、假设写全。${CONTRACT_COVERS_RULE}${CONTRACT_EXAMPLE_RULE}每个阶段写清交付物、工作包和执行官；检查命令由执行官交回。`,
    '行为要变的步骤默认 behavior: change；重构或保持行为不变写 behavior: preserve。',
    '你负责拆解：顺序、依赖、并行、风险、每一步交付什么，以及每条结果怎么算做到。不写实现步骤，不猜代码命令。',
    '队伍：你只写执行官（engine 从上面选，不写模型）；验收员由平台按风险开。工作包文件不能重叠；独立包开多位执行官（最多 3）；同文件或互相依赖并成一个包；给代码的测试和代码同包；工作区不能合并时只开一位。方案不合规自己改一版，不要问用户。',
    '先在回复里用两三句人话说清为什么这么拆、这次不做什么；不要复述目标或贴 JSON。',
    '这一回合只提交方案和队伍：不要 @ 任何人，不要自己派活；平台会校验、开通成员并开始第一步。',
    ...(pkg.history?.notes === '' || pkg.history?.notes === undefined ? [] : [pkg.history.notes]),
    ...(pkg.history?.brief === '' || pkg.history?.brief === undefined ? [] : [pkg.history.brief]),
  ].filter(Boolean).join('\n')
}

export const directPrompt = (task = null, singleMember = false) => {
  const pkg = task ?? {}
  const handoffBrief = pkg.planning?.handoffBrief ?? null
  const engines = pkg.planning?.engines ?? []
  return [
    `目标：${pkg.goal ?? ''}${briefSection(handoffBrief)}`,
    engineOptionsLine(engines),
    '口径可能影响结果时，先用一句话把你采用的口径写死；不要停下来问用户，也不要 @ 用户。',
    singleMember
      ? '这是单人房间：直接在当前工作区完成，不要等人对齐。'
      : '这个房间没有单独的规划师：直接在当前工作区完成，不要等人对齐。',
    ...(pkg.history?.notes === '' || pkg.history?.notes === undefined ? [] : [pkg.history.notes]),
    ...(pkg.history?.brief === '' || pkg.history?.brief === undefined ? [] : [pkg.history.brief]),
  ].filter(Boolean).join('\n')
}
