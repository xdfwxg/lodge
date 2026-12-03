import { INTERNAL_PROMPT_MARKER } from '../../../internal-prompts.js'
import { proofSpecOf } from '../../../../../shared/proof.js'
import { stageGuidance } from '../../../prompt-modes.js'
import { historyForTurnOf } from '../../../history-contract.js'
import { sanitizeUntrusted } from '../../../../../shared/untrusted-text.js'
import { humanLabelOf } from '../../../human-name.js'

// 平台已经量过的事，别让执行官再猜：同一阶段上一次复核在这份交付上跑出来的结果，
// 按契约条目标回原处。重做、重派读的是同一份事实，不再各自拼一段“上次怎么了”。
const measurementsOf = (messages, index) => {
  const verdict = [...(messages ?? [])].reverse().find(message => (
    message?.kind === 'verdict' &&
    (message.meta?.stage ?? -1) === index &&
    Array.isArray(message.meta?.acceptanceChecks)
  ))
  return Array.isArray(verdict?.meta?.acceptanceChecks) ? verdict.meta.acceptanceChecks : []
}

const measuredLines = (checks, id) => {
  const check = checks.filter(item => item?.id === id).at(-1)
  if (check === undefined) return []
  const label = check.status === 'passed'
    ? '通过'
    : check.status === 'failed'
      ? `没跑绿${Number.isInteger(check.exit) ? `（退出码 ${check.exit}）` : ''}`
      : '没跑成'
  const lines = [`  平台上次在这份交付上跑过：${sanitizeUntrusted(check.command ?? '契约例子', 200)} → ${label}`]
  const failures = Array.isArray(check.exampleProbe?.failures) ? check.exampleProbe.failures : []
  for (const failure of failures.slice(0, 2)) {
    lines.push(`    例子没对上：${sanitizeUntrusted(failure.input ?? '', 160)} → 期望「${sanitizeUntrusted(failure.expect ?? '', 120)}」，实际「${sanitizeUntrusted(failure.actual ?? '', 120)}」`)
  }
  return lines
}

// 执行官的阶段交接包：由代码装配，规划师只决定交给谁，不转述事实。
export const studioWorkerPrompt = ({
  room,
  messages,
  memberId = '',
  stage,
  workPackage = null,
  proofFile = 'lodge-proof.json',
  index,
  rework = false,
  note = '',
  readOnly = false,
  workspace = {},
  port,
  environment,
}) => {
  const contract = room.plan?.contract ?? null
  const preserve = stage?.behavior === 'preserve'
  const clauseIds = Array.isArray(stage.clauseIds) ? stage.clauseIds : []
  const clauses = contract === null
    ? []
    : (contract.outcomes ?? []).filter(outcome => clauseIds.length === 0 || clauseIds.includes(outcome.id))
  const assignedPackages = workPackage === null ? [] : (Array.isArray(workPackage) ? workPackage : [workPackage])
  const packageClauses = [...new Set(assignedPackages.flatMap(item => (
    Array.isArray(item?.clauseIds) ? item.clauseIds : []
  )).filter(Boolean))]
  const measurements = measurementsOf(messages, index)
  const proof = proofSpecOf(proofFile)
  return [
    `阶段 ${index + 1}「${sanitizeUntrusted(stage.title, 120)}」。这一步要交付：${sanitizeUntrusted(stage.deliverable ?? room.goal ?? '', 500)}`,
    ...(clauses.length === 0
      ? []
      : [
        '这一步要对上的契约：',
        ...clauses.map(outcome => [
          `- [${sanitizeUntrusted(outcome.id, 40)}] ${sanitizeUntrusted(outcome.statement, 300)}（看到什么算做到：${sanitizeUntrusted(outcome.observable, 300)}）`,
          ...(outcome.acceptance?.kind === 'evidence'
            ? [
              '  交回时给这条要求一条检查命令（checks）：在改动前会失败、在交付上通过；平台两边各跑一次，起点也绿的不算。',
              ...(outcome.acceptance.examples === undefined
                ? []
                : [`  契约给的例子（${outcome.acceptance.examples.length} 条），检查要覆盖它们：${outcome.acceptance.examples.map(example => `${sanitizeUntrusted(example.input, 200)} → ${sanitizeUntrusted(example.expect, 200)}`).join('；')}`]),
            ]
            : []),
          ...(outcome.acceptance?.kind === 'judgment'
            ? [`  人怎么判：${sanitizeUntrusted(outcome.acceptance.why, 300)}`]
            : []),
          ...measuredLines(measurements, outcome.id),
        ].join('\n')),
        ...((contract.boundaries ?? []).length === 0 ? [] : [`边界：${contract.boundaries.map(item => sanitizeUntrusted(item, 200)).join('；')}`]),
        ...((contract.nonGoals ?? []).length === 0 ? [] : [`不做：${contract.nonGoals.map(item => sanitizeUntrusted(item, 200)).join('；')}`]),
        ...((contract.assumptions ?? []).length === 0 ? [] : [`前提假设：${contract.assumptions.map(item => sanitizeUntrusted(item, 200)).join('；')}；哪条不成立就停下来说明`]),
      ]),
    ...(packageClauses.length === 0
      ? []
      : [`你这个包负责的契约要求：${packageClauses.map(id => `[${sanitizeUntrusted(id, 40)}]`).join('、')}。这些要求由验收员逐条核，你只需要把东西做出来、并给出能重跑的检查。`]),
    '开工前先读工作区里的 .crew/gate-context.json：claim.dispatchId 就是这一拍的 claimId。调用 lodge_gate_claim_task 时带上 claimId，next 写你打算做的下一步，files 写打算改的文件（只能在派的包里）；交回时 lodge_gate_submit_work 也带上同一个 claimId。没有认领或 claimId 对不上，submit_work 会被拒。',
    `交付时写 \`${proof.file}\`：\`{"entry":"${proof.entry}"}\`，需要的话再给 \`"steps":["另外几条命令"]\`。格式也写在 .crew/gate-context.json 的 proof 里。平台会在干净副本里原样执行；跑绿就算可重跑，跑红就不算。证明只说明交付能重跑，不负责对账契约要求。辅助脚本必须放进交付的仓库（例如 tools/），不要用 .lodge/、临时目录或工作区外的文件——干净副本里没有它们。`,
    preserve
      ? '这一步要保持原有行为：证明在改动前后都应该通过，不能为了让它变红而改坏旧行为。'
      : '这一步要改变行为：证明必须在改动前的版本上失败、在交付上通过；在旧版本上也绿的检查证明不了这次改动。',
    '写不出可执行证明就如实说明，不要伪造。',
    // 检查由执行官写，但不由执行官说了算：平台在起点和交付上各跑一次，绑不住的检查不算数。
    ...(clauses.some(outcome => outcome.acceptance?.kind === 'evidence')
      ? ['每条 evidence 要求交一条能被平台重跑的命令：在改动前的版本上会失败、在交付上通过；把实现退回后仍然绿的也不算。写不出这样的检查就如实说明卡在哪。']
      : []),
    // 实现和测试一起犯错时测试会跟着绿：期望值只能来自目标原话，不能从自己的实现倒推。
    '先把目标或契约的每句话翻成具体的「输入 → 期望输出」，再把它们写成测试；测试写目标，不写实现。目标说“去掉/删除 X”，就是结果里不出现 X，也不要拿别的字符顶替；验收会按这句话亲手跑。',
    // note 不只是“上轮做错了”：平台重派时的补充（比如上一回合被写边界停下、改了哪些文件）
    // 也要原样交到这一回合，否则它只会照着同样的做法再撞一次。
    rework
      ? `${humanLabelOf()}说上一轮结果不对：${note === '' ? '没有补充说明，请重新对照目标。' : sanitizeUntrusted(note, 2000)}。先重读目标、done 和约束；如果目标理解有误，先在回复里指出并停止；否则按新要求重做。`
      : note === ''
        ? ''
        : `平台补充：${sanitizeUntrusted(note, 2000)}`,
    workPackage === null
      ? ''
      : Array.isArray(workPackage)
        ? `你的工作包：${workPackage.map(item => `${item.title}（${(item.files ?? []).join('、') || '未指定文件'}；clauseIds：${(item.clauseIds ?? []).join('、') || '未指定'}）`).join('；')}。按顺序做完，只改这些文件；包外还要动的，先调用 lodge_gate_request_scope 申请，不要直接改。`
        : `你的工作包：${workPackage.title}；只改 ${(workPackage.files ?? []).join('、') || '这一步需要的文件'}；负责的 clauseIds：${(workPackage.clauseIds ?? []).join('、') || '未指定'}。包外还要动的，先调用 lodge_gate_request_scope 申请，不要直接改。`,
    ...stageGuidance({ readOnly }),
    historyForTurnOf({ room, messages, memberId }).brief,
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
    '回复时像对同事说话：先说做了什么、结果怎样；有多条结果或问题时用短列表，单条一两句说完，不复述目标。',
    '做完直接汇报结果，不要写过程；最后一句写清交给谁（写名字，不带 @），复核和投递由系统安排。',
    INTERNAL_PROMPT_MARKER,
  ].filter(Boolean).join('\n')
}
