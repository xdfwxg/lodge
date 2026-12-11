import { INTERNAL_PROMPT_MARKER } from '../../../internal-prompts.js'
import { STAGE_STATE } from '../../../../../shared/states.js'
import { stageGuidance } from '../../../prompt-modes.js'
import { contractLimitsOf, taskPackageOf } from '../../../task-package.js'
import { sanitizeUntrusted } from '../../../../../shared/untrusted-text.js'
import { attachmentTags } from '../../../../../shared/attachments.js'
import { renderStateOf } from '../../../../../shared/capability-state.js'
import { humanLabelOf } from '../../../human-name.js'

// 平台已经量过的事，别让执行官再猜：同一阶段上一次复核在这份交付上跑出来的结果，
// 由任务包按契约条目带进来，不在提示词里再从消息拼一遍。
const measuredLines = (checks, id) => {
  const check = (Array.isArray(checks) ? checks : []).filter(item => item?.id === id).at(-1)
  if (check === undefined) return []
  const label = check.status === 'passed'
    ? '通过'
    : check.status === 'failed'
      ? `没跑绿${Number.isInteger(check.exit) ? `（退出码 ${check.exit}）` : ''}`
      : '没跑成'
  return [`  平台上次在这份交付上跑过：${sanitizeUntrusted(check.command ?? '检查', 200)} → ${label}`]
}

// 执行官的阶段交接包：由代码装配，规划师只决定交给谁，不转述事实。
export const studioWorkerPrompt = ({
  room,
  messages,
  memberId = '',
  stage,
  workPackage = null,
  task = null,
  index,
  rework = false,
  note = '',
  source = 'you',
  readOnly = false,
  workspace = {},
  port,
  environment,
}) => {
  const pkg = task ?? taskPackageOf({
    room,
    memberId,
    messages,
    stage,
    workPackage,
    stageIndex: index,
  })
  const preserve = pkg.stage?.behavior === 'preserve'
  const clauseIds = pkg.stage?.clauseIds ?? []
  // 返工这一拍只讲还没过的要求；验收清单本身仍是整步的（任务身份不变）。
  const clauses = Array.isArray(pkg.focusClauseIds) && pkg.focusClauseIds.length > 0
    ? pkg.acceptance.filter(item => pkg.focusClauseIds.includes(item.id))
    : pkg.acceptance
  const assignedPackages = pkg.workPackage === null
    ? []
    : (Array.isArray(pkg.workPackage) ? pkg.workPackage : [pkg.workPackage])
  const packageClauses = [...new Set(assignedPackages.flatMap(item => (
    Array.isArray(item?.clauseIds) ? item.clauseIds : []
  )).filter(Boolean))]
  const contract = pkg.contract
  const hasContract = contractLimitsOf(contract) !== null
  // 整轮位置是事实：执行官要知道“为什么是这一步、前后还有什么”，而不是只看眼前一包。
  const stageInfo = pkg.stages?.find(item => item.index === pkg.identity.stageIndex) ?? pkg.stages?.[0] ?? null
  const stepHeading = sanitizeUntrusted(stageInfo?.heading ?? `第 ${stageInfo?.number ?? index + 1} 步`, 120)
  const stageMap = (pkg.stages ?? [])
    .map(item => `${item.heading}${item.state === STAGE_STATE.passed ? '（已过）' : ''}`)
    .join('；')
  const remaining = pkg.remainingDeliverableCount ?? 0
  const dependsOn = Array.isArray(pkg.stage?.dependsOn) ? pkg.stage.dependsOn : []
  // 返工时把平台上一次的渲染图带上：执行官不必自己搭一套，就能看到被退回的样子。
  // 只给声明了图片能力的引擎；看不到图的引擎拿到附件只会多一条死信息。
  const capabilities = pkg.environment?.capabilities ?? {}
  const vision = capabilities.vision
  const workerMember = (Array.isArray(room?.members) ? room.members : [])
    .find(item => item?.id === memberId) ?? null
  // 信封里的 vision 是这一回合的事实；老任务包没有这一项时退回成员身体，缺省按看不到处理。
  const canSeeImages = vision === 'available' ||
    (vision === undefined && workerMember?.body?.capabilities?.images === true)
  const previews = !canSeeImages
    ? []
    : (Array.isArray(room?.previews) ? room.previews : [])
      .filter(item => item?.stage === pkg.identity.stageIndex && typeof item?.path === 'string' && item.path !== '')
      .slice(-2)
  const dependencyLabels = dependsOn.map(at => {
    const number = pkg.stages?.find(item => item.index === at)?.number
    return Number.isInteger(number) ? `第 ${number} 步` : `阶段 ${at + 1}`
  })
  // 能力来自任务包里的同一份信封：没有渲染器就不承诺渲染工具，看不到图的引擎不教它用 Read 看。
  const render = capabilities.render !== undefined
    ? renderStateOf(capabilities.render)
    : renderStateOf(room?.render)
  const renderFormats = ['svg', 'html'].filter(key => render[key] === 'available').map(key => key.toUpperCase())
  const renderUnknown = ['svg', 'html'].some(key => render[key] === 'unknown')
  const canCompare = render.svg === 'available'
  const renderLine = renderFormats.length > 0
    ? canSeeImages
      ? `要看渲染结果、切图${canCompare ? '或比较改图前后' : ''}，用 lodge_gate 的 render_image${canCompare ? ' / compare_images' : ''}：前者把 ${renderFormats.join('/')} 渲成 PNG（可给尺寸、倍率、背景、裁剪）${canCompare ? '，后者给像素差异和差异图' : ''}；出了 PNG 再用 Read 看。`
      : `要看渲染结果，用 lodge_gate 的 render_image（把 ${renderFormats.join('/')} 渲成 PNG）${canCompare ? '；你读不了图像时，用 compare_images 的像素差异判断' : ''}。图和像素数字会交给验收员和人；看不到时会如实标。`
    : renderUnknown
      ? canSeeImages
        ? '要看渲染结果、切图或比较改图前后，用 lodge_gate 的 render_image / compare_images：前者把 HTML/SVG 渲成 PNG（可给尺寸、倍率、背景、裁剪），后者给像素差异和差异图；出了 PNG 再用 Read 看。'
        : '要看渲染结果，用 lodge_gate 的 render_image（把 HTML/SVG 渲成 PNG）和 compare_images（像素差异）；你读不了图像时按数字判断。图和像素数字会交给验收员和人；看不到时会如实标。'
      : ''
  return [
    `当前步骤：${stepHeading}。这一步要交付：${sanitizeUntrusted(pkg.stage?.deliverable ?? pkg.goal ?? '', 500)}`,
    // 完整问题是原话，不是摘要：范围由工作包和边界约束，不靠隐藏目标。
    ...(typeof pkg.goal !== 'string' || pkg.goal.trim() === ''
      ? []
      : [`整轮目标（原话）：${sanitizeUntrusted(pkg.goal, 1000)}`]),
    ...(stageMap === '' ? [] : [`整轮阶段：${stageMap}。${dependencyLabels.length === 0 ? '' : `依赖：${dependencyLabels.join('、')}；`}后面还有 ${remaining} 个交付步骤。`]),
    ...(Number.isInteger(contract?.revision)
      ? [`合同：第 ${contract.revision} 版${typeof contract.hash === 'string' && contract.hash !== '' ? `（${contract.hash.slice(0, 15)}…）` : ''}。`]
      : []),
    ...(typeof pkg.baseline?.head !== 'string' || pkg.baseline.head === ''
      ? []
      : [`起点：${sanitizeUntrusted(pkg.baseline.head, 60)}${Array.isArray(pkg.baseline.dirtyFiles) && pkg.baseline.dirtyFiles.length > 0 ? `，开工前已有 ${pkg.baseline.dirtyFiles.length} 个改动` : ''}。`]),
    ...(clauses.length === 0
      ? []
      : [
        '这一步要对上的契约：',
        ...clauses.map(outcome => [
          `- [${sanitizeUntrusted(outcome.id, 40)}] ${sanitizeUntrusted(outcome.statement, 300)}（看到什么算做到：${sanitizeUntrusted(outcome.observable, 300)}）`,
          ...(Array.isArray(outcome.covers) && outcome.covers.length > 0
            ? [`  目标原话：${outcome.covers.map(item => sanitizeUntrusted(item, 300)).join(' / ')}`]
            : []),
          ...(outcome.acceptance?.kind === 'evidence'
            ? ['  交回时在 proof 里给这条要求一条检查命令：在改动前会失败、在交付上通过；平台两边各跑一次，起点也绿的不算。']
            : []),
          ...(outcome.acceptance?.kind === 'judgment'
            ? [`  人怎么判：${sanitizeUntrusted(outcome.acceptance.why, 300)}`]
            : []),
          ...measuredLines(outcome.lastChecks, outcome.id),
        ].join('\n')),
      ]),
    ...(packageClauses.length === 0
      ? []
      : [`你这个包负责的契约要求：${packageClauses.map(id => `[${sanitizeUntrusted(id, 40)}]`).join('、')}。这些要求由验收员逐条核，你只需要把东西做出来、并给出能重跑的检查。`]),
    // 返工不是把整步再讲一遍：只列出还没过关的要求，其它已经验过或归人。
    ...(!Array.isArray(pkg.focusClauseIds) || pkg.focusClauseIds.length === 0
      ? []
      : [`这次返工只覆盖这些没过的要求：${pkg.focusClauseIds.map(id => `[${sanitizeUntrusted(id, 40)}]`).join('、')}；不在其中的要求已经验过或归人判断，不要重做。`]),
    // 验收例子、边界、proof 形状和 claim 都只写在先读文件里，prompt 不再抄第二份。
    '开工前读工作区里的 .crew/gate-context.json：验收例子、边界、proof 格式和 claim 都在这里。按其中的 claim 调用 lodge_gate_claim_task 认领，做完用 lodge_gate_submit_work 交回，字段按工具说明；没有认领或 claimId 对不上会被拒。',
    // 视觉类交付要让引擎看见自己的结果：能力来自任务包，没声明就不承诺。
    ...(renderLine === '' ? [] : [renderLine]),
    ...(hasContract ? ['边界、非目标和假设在 gate-context 的 contract 里；哪条假设不成立就停下来说明。'] : []),
    'proof 只放进 submit_work，不是工作区文件；辅助脚本要作为工作包文件随交付走，不要用 .lodge/、临时目录或工作区外的文件。',
    preserve
      ? '这一步要保持原有行为：证明在改动前后都应该通过，不能为了让它变红而改坏旧行为。'
      : '这一步要改变行为：证明必须在改动前的版本上失败、在交付上通过；在旧版本上也绿的检查证明不了这次改动。',
    '写不出可执行证明就如实说明，不要伪造。',
    // 实现和测试一起犯错时测试会跟着绿：期望值只能来自目标原话，不能从自己的实现倒推。
    '命令验收的阶段，改动里必须有测试改动。先把目标或契约的每句话翻成具体的「输入 → 期望输出」，再把它们写成测试；测试写目标，不写实现。目标说“去掉/删除 X”，就是结果里不出现 X，也不要拿别的字符顶替；验收会按这句话亲手跑。',
    // note 不只是“上轮做错了”：平台重派时的补充（比如上一回合被写边界停下、改了哪些文件）
    // 也要原样交到这一回合，否则它只会照着同样的做法再撞一次。
    rework
      ? note === ''
        ? source === 'you'
          ? '你让这一步重新做了一遍。先重读目标、done 和约束，按新要求完成。'
          : source === 'planner'
            ? '规划师重新安排了这一步。先重读目标、done 和约束，按新要求完成。'
            : '平台重新派发这一步：上一轮没有交回结果。先重读目标、done 和约束，按新要求完成。'
        : `${source === 'verifier' ? '验收员' : source === 'planner' ? '规划师' : source === 'you' ? humanLabelOf() : '平台'}说上一轮结果不对：${sanitizeUntrusted(note, 2000)}。先重读目标、done 和约束；如果目标理解有误，先在回复里指出并停止；否则按新要求重做。`
      : note === ''
        ? ''
        : `平台补充：${sanitizeUntrusted(note, 2000)}`,
    ...(!rework || previews.length === 0
      ? []
      : [
        '平台带上了上一次的渲染结果；先看图像，再决定改哪里：',
        attachmentTags(previews.map(item => ({ kind: 'image', path: item.path, name: item.name }))),
      ]),
    pkg.workPackage === null
      ? ''
      : Array.isArray(pkg.workPackage)
        ? `你的工作包：${pkg.workPackage.map(item => `${item.title}（${(item.files ?? []).join('、') || '未指定文件'}；clauseIds：${(item.clauseIds ?? []).join('、') || '未指定'}）`).join('；')}。按顺序做完，只改这些文件；包外还要动的，先调用 lodge_gate_request_scope 申请，不要直接改。`
        : `你的工作包：${pkg.workPackage.title}；只改 ${(pkg.workPackage.files ?? []).join('、') || '这一步需要的文件'}；负责的 clauseIds：${(pkg.workPackage.clauseIds ?? []).join('、') || '未指定'}。包外还要动的，先调用 lodge_gate_request_scope 申请，不要直接改。`,
    ...stageGuidance({ readOnly }),
    pkg.history.brief,
    workspace.parallel === true
      ? workspace.isolation === 'worktree'
        ? '你在自己的 worktree 里与其他执行官并行工作；只改自己的 worktree，系统会把候选分支合并到房间分支。'
        : '你在自己的隔离副本里与其他执行官并行工作；只改自己的副本，系统会按文件合并到房间目录。'
      : '在当前工作文件夹完成。',
    port === undefined ? '' : `如需起本地服务，用 PORT=${port}。`,
    environment?.linked?.includes('node_modules')
      ? 'node_modules 已软链为只读依赖，不要修改它。'
      : '',
    workspace.candidate === true ? '系统会提交候选。' : '不要改房间记录。',
    INTERNAL_PROMPT_MARKER,
  ].filter(Boolean).join('\n')
}
