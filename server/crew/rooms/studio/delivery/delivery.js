import { independenceLabel } from '../../../digest.js'
import { proofReceiptViewOf } from '../../../check-receipts.js'
import { memberLabelMap } from '../../../members/labels.js'
import { artifactKindOf } from '../../../../../shared/artifact.js'
import { currentVerdictOf, reworkFloor } from '../../../../../shared/attempt.js'
import { deliveryKindOf } from '../../../../../shared/delivery.js'
import { judgmentOf, verdictPassed } from '../../../../../shared/judgment.js'
import { evidenceView } from '../../../evidence.js'
import { acceptanceResidualOf } from '../../../acceptance-residual.js'
import { goalCoverageOf } from '../../../../../shared/goal-coverage.js'
import { visualClauseIdsOf } from '../../../../../shared/contract.js'
import { verificationObligationsOf } from '../acceptance/verification-obligations.js'

const unique = values => [...new Set(values.filter(value => typeof value === 'string' && value !== ''))]

// 复核独立性是交付事实：跨厂商才是独立复核；高风险又拿不到跨厂商验收时，
// 交付清单明写“要人抽查”，不把同源复核记成独立。
// 一份交付花了什么：每回合的 engine/model/vendor/token/cost 汇总到清单里。
// 费用只加引擎真报过的数；混合时是 partial，全没报才是 unknown。
const accountingOf = events => {
  const turns = (Array.isArray(events) ? events : [])
    .filter(event => event?.type === 'turn.accounted')
    .map(event => event.payload ?? {})
  const reported = turns.filter(turn => turn.costStatus === 'reported' && Number.isFinite(turn.costMicroUsd))
  // token 只加引擎真报过的回合；有回合没报时是 partial，全没报才是 unknown。
  const knownTokens = turns.filter(turn => turn.tokensStatus !== 'unknown')
  const listOf = key => unique(turns.map(turn => turn[key]))
  return {
    turns: turns.length,
    engines: listOf('engine'),
    vendors: listOf('vendor'),
    models: listOf('model'),
    tokens: {
      input: knownTokens.reduce((sum, turn) => sum + (Number(turn.tokens?.input) || 0), 0),
      output: knownTokens.reduce((sum, turn) => sum + (Number(turn.tokens?.output) || 0), 0),
    },
    tokensStatus: turns.length === 0 || knownTokens.length === 0
      ? 'unknown'
      : knownTokens.length === turns.length ? 'reported' : 'partial',
    costMicroUsd: reported.reduce((sum, turn) => sum + turn.costMicroUsd, 0),
    costStatus: turns.length === 0 || reported.length === 0
      ? 'unknown'
      : reported.length === turns.length ? 'reported' : 'partial',
  }
}

const reviewFactsOf = ({ room = null, messages = [], events = [] } = {}) => {
  const highRisk = room?.highRisk === true || room?.workRound?.highRisk === true
  const { counts } = verificationObligationsOf({ room, messages, events })
  return {
    independence: typeof room?.independence === 'string' ? room.independence : null,
    label: independenceLabel(room),
    highRisk,
    // 义务级风险：交付卡能说清这份交付里有几条要求需要人看或验收员判。
    highRiskObligations: counts?.highRisk ?? 0,
    humanSampleRequired: highRisk && room?.independence !== 'vendor',
  }
}

const artifactList = (messages, roots = [], { withContent = false } = {}) => {
  const normalizedRoots = roots.filter(root => typeof root === 'string' && root !== '').map(root => root.replace(/\/$/, ''))
  const byPath = new Map()
  const absolute = (message, path) => {
    if (typeof path !== 'string' || path === '') return null
    if (path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)) return path
    if (typeof message.meta?.repoPath === 'string' && message.meta.repoPath !== '') {
      return `${message.meta.repoPath.replace(/\/$/, '')}/${path}`
    }
    return normalizedRoots.length === 0 ? path : null
  }
  for (const message of messages) {
    const listed = [
      ...(message.meta?.artifacts ?? []),
      ...(message.meta?.files ?? []).map(file => ({ path: file })),
      ...(message.meta?.changedFiles ?? []).map(file => ({ path: file })),
    ]
    for (const artifact of listed) {
      const path = absolute(message, artifact?.path)
      if (path === null) continue
      if (normalizedRoots.length > 0 && !normalizedRoots.some(root => path === root || path.startsWith(`${root}/`))) continue
      const root = normalizedRoots
        .filter(item => path === item || path.startsWith(`${item}/`))
        .sort((a, b) => b.length - a.length)[0]
      byPath.set(path, {
        path,
        relativePath: root === undefined || path === root ? path : path.slice(root.length + 1),
        kind: artifactKindOf(path),
        bytes: Number.isFinite(artifact.bytes) ? artifact.bytes : null,
        ...(withContent && typeof artifact.content === 'string' ? { content: artifact.content } : {}),
      })
    }
  }
  return [...byPath.values()]
}

// 平台截下的渲染图也是交付的一部分：让人一眼看到做出来的样子。
const previewArtifacts = room => {
  const roots = [room.repoPath, ...Object.values(room.worktrees ?? {})]
    .filter(root => typeof root === 'string' && root !== '')
    .map(root => root.replace(/\/$/, ''))
  return (Array.isArray(room.previews) ? room.previews : []).flatMap(preview => {
    const path = typeof preview?.local === 'string' ? preview.local : ''
    if (path === '') return []
    const root = roots
      .filter(item => path === item || path.startsWith(`${item}/`))
      .sort((a, b) => b.length - a.length)[0]
    if (roots.length > 0 && root === undefined) return []
    return [{
      path,
      // 输入参考图用原路径当标签，不进“交付文件”计数；交付渲染仍是主预览。
      relativePath: preview.reference === true
        ? String(preview.label ?? '输入')
        : (root === undefined || path === root ? path : path.slice(root.length + 1)),
      kind: 'image',
      role: preview.reference === true ? 'reference' : 'render',
      bytes: Number.isFinite(preview.bytes) ? preview.bytes : null,
    }]
  })
}

// 交付追溯：每条合同要求落在哪一步、哪次派发、哪份证据、哪条判定、返工几次。
// 只从房间事实生成；交付完成时快照一份，之后读快照，不再随消息变化。
const outputsOf = result => (Array.isArray(result?.meta?.outputs) ? result.meta.outputs : [])
  .map(item => ({
    path: typeof item?.path === 'string' ? item.path : '',
    ...(typeof item?.sha256 === 'string' && item.sha256 !== '' ? { sha256: item.sha256 } : {}),
    ...(Number.isFinite(item?.bytes) ? { bytes: item.bytes } : {}),
  }))
  .filter(item => item.path !== '')

const sourcesOf = result => (
  result?.meta?.sources !== null && typeof result?.meta?.sources === 'object' && !Array.isArray(result.meta.sources)
    ? result.meta.sources
    : null
)

const grantOf = grant => {
  if (grant === null || typeof grant !== 'object' || Array.isArray(grant)) return null
  return {
    work: grant.work ?? null,
    network: grant.network ?? null,
    backend: grant.backend ?? null,
    sandbox: grant.sandbox ?? null,
    policyHash: grant.policyHash ?? null,
    osBuild: grant.osBuild ?? null,
  }
}

// 一条结果上的判定：重做线之后、绑定同一份证据的所有票；判定归哪版契约一起留下。
const verdictsOf = ({ messages, stageIndex, result, floor }) => messages
  .filter(message => (
    message?.kind === 'verdict' &&
    (message.meta?.stage ?? 0) === stageIndex &&
    (message.seq ?? 0) > floor &&
    (result === null || result === undefined ||
      message.meta?.evidenceId === undefined || message.meta.evidenceId === result.id)
  ))
  .map(message => ({
    id: message.id ?? null,
    verifier: message.meta?.verifier ?? message.authorId ?? null,
    pass: verdictPassed(message),
    reason: judgmentOf(message)?.reason ?? message.text ?? '',
    contractRevision: Number.isInteger(message.meta?.contractRevision) ? message.meta.contractRevision : null,
  }))

const receiptsOfDelivery = ({ events = [], deliveryIds }) => (Array.isArray(events) ? events : [])
  .filter(event => event?.type === 'check.receipt' && deliveryIds.has(event.payload?.deliveryId))
  .map(event => {
    const receipt = event.payload ?? {}
    return {
      id: receipt.id ?? null,
      deliveryId: receipt.deliveryId ?? null,
      clauseIds: Array.isArray(receipt.clauseIds) ? receipt.clauseIds : [],
      origin: receipt.origin ?? null,
      phase: receipt.phase ?? null,
      command: receipt.command ?? '',
      status: receipt.status ?? null,
      exit: Number.isInteger(receipt.exit) ? receipt.exit : null,
      vacuous: receipt.vacuous === true,
      mutationStatus: receipt.mutationStatus ?? 'unknown',
      baselineStatus: receipt.baselineStatus ?? 'unknown',
      artifactSetHash: receipt.artifactSetHash ?? null,
      contractRevision: Number.isInteger(receipt.contractRevision) ? receipt.contractRevision : null,
    }
  })

// 交付追溯也是交付清单：完成时快照，之后只读。
// 所有引用（证据、收据、判定、产物哈希、技能/MCP）都从这里能对上，不重拼一份状态。
export const traceOfDelivery = (room, messages = [], { events = [], completedAt = null, commit = null } = {}) => {
  const contract = room.plan?.contract ?? null
  const stages = (room.stages ?? []).map((stage, index) => {
    // 和完成前置条件读同一份：重做线之后、绑定最新结果的那条判定。
    const { result, verdict, passed, released } = currentVerdictOf(messages, index)
    const floor = reworkFloor(messages, index)
    return {
      index,
      title: stage.title,
      state: stage.state,
      clauseIds: Array.isArray(stage.clauseIds) ? stage.clauseIds : [],
      evidenceId: result?.id ?? null,
      candidate: typeof result?.meta?.candidate === 'string' && result.meta.candidate !== '' ? result.meta.candidate : null,
      assignmentId: result?.meta?.assignmentId ?? null,
      obligationId: result?.meta?.obligationId ?? null,
      contractRevision: result?.meta?.contractRevision ?? null,
      viewHash: result?.meta?.viewHash ?? null,
      verdictId: verdict?.id ?? null,
      verdicts: verdictsOf({ messages, stageIndex: index, result, floor }),
      passed,
      released: released === true,
      ncrCount: messages.filter(message => (
        message.kind === 'rework' && (message.meta?.stage ?? 0) === index
      )).length,
      changedFiles: Array.isArray(result?.meta?.changedFiles) ? result.meta.changedFiles : [],
      outputs: outputsOf(result),
      sources: sourcesOf(result),
      grant: grantOf(result?.meta?.grant),
    }
  })
  const clauses = (contract?.outcomes ?? []).map(outcome => {
    const owners = stages.filter(stage => stage.clauseIds.includes(outcome.id))
    return {
      id: outcome.id,
      statement: outcome.statement,
      observable: outcome.observable,
      stages: owners.map(stage => stage.index),
      passed: owners.length > 0 && owners.every(stage => stage.passed === true),
    }
  })
  const deliveryIds = new Set(stages.map(stage => stage.evidenceId).filter(id => typeof id === 'string' && id !== ''))
  const artifacts = []
  const seen = new Set()
  for (const source of stages.flatMap(stage => stage.outputs)) {
    const key = `${source.path}\u0000${source.sha256 ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    artifacts.push(source)
  }
  const inputFiles = Array.isArray(room.inputs?.files) ? room.inputs.files : []
  return {
    manifestVersion: 1,
    roomId: room.id ?? null,
    roundId: room.workRound?.id ?? room.activeRoundId ?? null,
    goal: room.goal ?? '',
    contractRevision: Number.isInteger(contract?.revision) ? contract.revision : null,
    contractHash: typeof contract?.hash === 'string' ? contract.hash : null,
    // 改版带影响面：交付卡能说清这一版改了什么、旧检查作废了几条。
    changes: Array.isArray(contract?.changes) ? contract.changes : [],
    ...(contract?.impact === null || typeof contract?.impact !== 'object' ? {} : { impact: contract.impact }),
    clauses,
    stages,
    receipts: receiptsOfDelivery({ events, deliveryIds }),
    review: reviewFactsOf({ room, messages, events }),
    accounting: accountingOf(events),
    artifacts,
    inputs: inputFiles.map(item => ({
      inputId: item?.inputId ?? '',
      name: item?.name ?? '',
      mime: item?.mime ?? '',
      sha256: item?.sha256 ?? '',
    })),
    completedAt: Number.isFinite(completedAt) ? completedAt : null,
    commit: typeof commit === 'string' && commit !== '' ? commit : null,
  }
}

// 完成态交付卡只读投影：目标、阶段、结果证据、改动文件、结论与 commit。
export const buildDelivery = (room, messages = []) => {
  const view = evidenceView(messages)
  const stages = room.stages.map((stage, index) => {
    const stageMessages = messages.filter(message => (message.meta?.stage ?? 0) === index)
    const results = view.forStageAll(index, { result: true })
      .map(message => ({
        id: message.id,
        evidenceId: message.id,
        // 复现包用回合身份把边界指纹和这一回合对上。
        turnId: typeof message.meta?.turnId === 'string' ? message.meta.turnId : null,
        changedFiles: Array.isArray(message.meta?.changedFiles) ? message.meta.changedFiles : [],
        resultText: typeof message.meta?.resultText === 'string' ? message.meta.resultText : '',
        proof: message.meta?.proof !== null && typeof message.meta?.proof === 'object' ? message.meta.proof : null,
        // 这一回合实际跑在什么边界里：平台事实，随结果交给结果卡。
        grant: message.meta?.grant !== null && typeof message.meta?.grant === 'object' ? message.meta.grant : null,
        // 实际去过的远程主机：复现包和结果卡说清“只连过谁”。
        egress: Array.isArray(message.meta?.egress) ? message.meta.egress : [],
        // 实际加载的技能/MCP 指纹：复现包用，界面不展示。
        sources: message.meta?.sources !== null && typeof message.meta?.sources === 'object' ? message.meta.sources : null,
        // 交付内容的内容指纹：复现包用，界面不展示；跳过和超限也要原样带过去。
        outputs: Array.isArray(message.meta?.outputs) ? message.meta.outputs : [],
        outputsSkipped: Array.isArray(message.meta?.outputsSkipped) ? message.meta.outputsSkipped : [],
        outputsOmitted: Number.isFinite(message.meta?.outputsOmitted) ? message.meta.outputsOmitted : 0,
        simulated: message.meta?.simulated === true,
      }))
    // 交付卡只认这一段最后一次交付的判定：重做前的退回和更早的 PASS 不进结论。
    const floor = reworkFloor(messages, index)
    const latestResult = view.resultForStage(index)
    const verdicts = stageMessages
      .filter(message => (
        message.kind === 'verdict' &&
        (message.seq ?? 0) > floor &&
        (latestResult === undefined || message.meta?.evidenceId === undefined || message.meta.evidenceId === latestResult.id)
      ))
      .map(message => ({
        id: message.id,
        authorId: message.authorId ?? 'verifier',
        pass: verdictPassed(message),
        text: judgmentOf(message)?.reason || message.text || '',
        evidenceId: message.meta?.evidenceId ?? null,
        // 平台跑过的契约检查：结果卡直接引用这一份，不另存第二份。
        checks: Array.isArray(message.meta?.acceptanceChecks) ? message.meta.acceptanceChecks : [],
      }))
    const latestEvidence = results.at(-1) ?? null
    // 人放行是晚于判定的一等事实：交付卡不能把这一步说成“验收员判退回”。
    const current = currentVerdictOf(messages, index)
    return {
      index,
      title: stage.title,
      kind: stage.kind,
      state: stage.state,
      // 每一步用了多久是事实：过程组看实时，交付卡看最终。
      activatedAt: Number.isFinite(stage.activatedAt) ? stage.activatedAt : null,
      passedAt: Number.isFinite(stage.passedAt) ? stage.passedAt : null,
      deliverable: stage.deliverable ?? null,
      results,
      verdicts,
      // 这一步最后算不算过：放行覆盖退回；判定过就是过。
      released: current.released === true,
      accepted: current.passed === true,
      // 有收据时读收据；旧证据摘要只作老房间的回退。
      proof: proofReceiptViewOf({
        receipts: room.receipts,
        deliveryId: latestEvidence?.evidenceId ?? null,
        behavior: stage.behavior === 'preserve' ? 'preserve' : 'change',
      }) ?? latestEvidence?.proof ?? null,
      changedFiles: unique(results.flatMap(result => result.changedFiles)),
    }
  })
  const changedFiles = unique(stages.flatMap(stage => stage.changedFiles))
  // 中途被边界挡住的动作：拒绝事实原话照抄，带回合身份；一处定义，卡片和记录共用。
  const denials = messages
    .filter(message => message.meta?.kind === 'denial')
    .map(message => ({
      id: message.id,
      text: typeof message.text === 'string' ? message.text : '',
      operation: message.meta?.operation ?? '',
      target: message.meta?.target ?? '',
      turnId: typeof message.turnId === 'string' ? message.turnId : null,
    }))
  // 交付卡只说两件事：这一轮的视觉结果该由机器核对、还是由人判断；渲染时有没有缺资源。
  // 视觉要求可能落在前面某一步，不能只看最后一步：人要在交付后看到整轮的视觉判断。
  const previews = Array.isArray(room.previews) ? room.previews : []
  const deliveredPlanStages = stages
    .filter(stage => (stage.results ?? []).length > 0 || (stage.verdicts ?? []).length > 0)
    .map(stage => room.stages?.[stage.index])
    .filter(stage => stage !== null && stage !== undefined)
  const hasVisual = kind => deliveredPlanStages.some(stage => (
    visualClauseIdsOf({ plan: room.plan, stage, kind }).size > 0
  ))
  const machineVisual = hasVisual('evidence')
  const humanVisual = hasVisual('judgment')
  const judgedBy = machineVisual && humanVisual
    ? 'mixed'
    : machineVisual
      ? 'machine'
      : humanVisual ? 'human' : null
  // 没有预览也要把“由人看”说出来：图可能没渲染出来，但视觉要求还在。
  const vision = previews.length === 0 && judgedBy === null
    ? null
    : {
      needed: true,
      // 整轮的视觉结果该由机器核对，还是由人判断；两者都有时是 mixed。
      judgedBy,
      // 预览没内联的外部资源（CDN、module 脚本）：图可能缺样式，人要知道。
      unloaded: unique(previews.flatMap(item => (Array.isArray(item.missing) ? item.missing : []))).length,
    }
  const lastAt = messages.reduce((latest, message) => Math.max(latest, message.ts ?? 0), 0)
  const completedAt = room.completedAt ?? (lastAt > 0 ? lastAt : null)
  // 当前这一轮的同类事实：和上一轮的摘要用同一组字段，卡上直接对比。
  const startedAt = Number(room.workRound?.startedAt)
  const verifiedStages = stages.filter(stage => (
    stage.kind === 'deliverable' && (stage.verdicts.length > 0 || stage.released === true)
  ))
  const summary = {
    completedAt,
    files: changedFiles.length,
    reworks: messages.filter(message => message.kind === 'rework').length,
    turns: Number(room.usage?.turns) || 0,
    costMicroUsd: Number(room.usage?.costMicroUsd) || 0,
    costStatus: typeof room.usage?.costStatus === 'string' ? room.usage.costStatus : null,
    durationMs: Number.isFinite(startedAt) && Number.isFinite(completedAt) && completedAt > startedAt
      ? completedAt - startedAt
      : null,
    passed: verifiedStages.length === 0
      ? null
      : verifiedStages.every(stage => stage.accepted === true),
  }
  // 常驻承诺每周都会产出一次；标题应该是这一期，不是把同一句目标再抄一遍。
  const periodOf = ts => {
    if (typeof ts !== 'number' || !Number.isFinite(ts)) return ''
    const date = new Date(ts)
    return `${date.getMonth() + 1}月${date.getDate()}日`
  }
  const periodName = periodOf(completedAt) === '' ? '本期' : `本期 · ${periodOf(completedAt)}`
  const delivery = {
    roomId: room.id,
    name: room.demo === true
      ? String(room.name ?? '').replace(/^示例[：:]\s*/, '')
      : room.promise === undefined || room.promise === null
        ? (String(room.goal ?? '').trim() || room.name)
        : periodName,
    goal: room.goal,
    sample: room.demo === true,
    completedAt,
    commit: typeof room.completedCommit === 'string' && room.completedCommit !== '' ? room.completedCommit : null,
    independenceLabel: independenceLabel(room),
    archived: Boolean(room.archivedAt),
    usage: room.usage ?? null,
    // 合同版本 + 条款 → 阶段 → 证据 → 判定；完成时快照，之后只读。
    trace: room.deliverySnapshot ?? traceOfDelivery(room, messages),
    memberNames: memberLabelMap(room),
    workspace: {
      provider: room.workspace?.provider ?? 'git',
      vcs: room.workspace?.capabilities?.vcs ?? 'none',
    },
    workspacePath: room.repoPath ?? Object.values(room.worktrees ?? {})[0] ?? null,
    sourcePath: room.sourceRepo ?? null,
    artifacts: [
      ...artifactList(
        messages,
        [room.repoPath, ...Object.values(room.worktrees ?? {})],
        { withContent: room.demo === true },
      ),
      ...previewArtifacts(room),
    ],
    stages,
    // 复现包和界面只拿摘要；完整命令输出仍在收据事实里。
    receipts: Array.isArray(room.receipts) ? room.receipts : [],
    changedFiles,
    previous: room.previousRound ?? null,
    summary,
    denials,
    vision,
    openQuestions: typeof room.openQuestion === 'string' && room.openQuestion.trim() !== ''
      ? [room.openQuestion.trim()]
      : [],
    evidenceCount: stages.reduce((total, stage) => total + stage.results.length, 0),
    acceptance: acceptanceResidualOf(room.plan?.contract),
    // 目标逐句有没有着落：契约要求接住，或在非目标里写明不做。
    goalCoverage: goalCoverageOf({
      goal: room.goal ?? '',
      outcomes: Array.isArray(room.plan?.contract?.outcomes) ? room.plan.contract.outcomes : [],
      nonGoals: Array.isArray(room.plan?.contract?.nonGoals) ? room.plan.contract.nonGoals : [],
    }),
  }
  delivery.kind = deliveryKindOf(delivery)
  return delivery
}
